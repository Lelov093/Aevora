/** Text and cell extraction from the initial set of owner QQ document formats. */
import { extname } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { unzipSync } from 'fflate'

const maxPdfPages = 12
const maxSheets = 8
const maxRows = 100
const maxColumns = 32
const maxExpandedOfficeBytes = 32 * 1024 * 1024

function decodeText(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) }
  catch (error) {
    // Windows text files can use the local GBK code page.
    return new TextDecoder('gb18030', { fatal: true }).decode(data)
  }
}

function officeEntries(data: Uint8Array, names: ReadonlySet<string>) {
  let bytes = 0, count = 0
  return unzipSync(data, { filter(entry) {
    bytes += entry.originalSize
    if (++count > 1024 || bytes > maxExpandedOfficeBytes) throw Error('QQ_OFFICE_EXPANSION_LIMIT')
    return names.has(entry.name)
  } })
}

function wordText(data: Uint8Array, stopAt: number): string {
  const entry = 'word/document.xml'
  const xml = officeEntries(data, new Set([entry]))[entry]
  if (!xml) return ''
  const text = decodeText(xml)
  if (/<!DOCTYPE/iu.test(text)) throw Error('QQ_OFFICE_DOCUMENT_TYPE_UNAVAILABLE')
  const parser = new XMLParser({ preserveOrder: true, trimValues: false, parseTagValue: false })
  const tree: unknown = parser.parse(text)
  const chunks: string[] = []
  let length = 0
  function add(text: string) { chunks.push(text); length += text.length }
  function collect(value: unknown, depth: number, inText: boolean) {
    if (!Array.isArray(value) || depth > 64) return
    for (const node of value) {
      if (length > stopAt) return
      if (typeof node !== 'object' || node === null) continue
      for (const [tag, child] of Object.entries(node)) {
        if (tag === '#text' && inText && typeof child === 'string') add(child)
        else if (tag === 'w:tab') add('\t')
        else if (tag === 'w:br') add('\n')
        else collect(child, depth + 1, tag === 'w:t')
        if (tag === 'w:p' || tag === 'w:tr') add('\n')
      }
    }
  }
  collect(tree, 0, false)
  return chunks.join('').trim()
}

async function spreadsheetText(data: Uint8Array, stopAt: number, signal: AbortSignal) {
  officeEntries(data, new Set())
  const { read, utils } = await import('xlsx')
  signal.throwIfAborted()
  const workbook = read(data, { type: 'array', sheetRows: maxRows })
  let partial = workbook.SheetNames.length > maxSheets
  const parts: string[] = []
  let length = 0
  for (const name of workbook.SheetNames.slice(0, maxSheets)) {
    signal.throwIfAborted()
    const sheet = workbook.Sheets[name]
    if (!sheet?.['!ref']) continue
    const range = utils.decode_range(sheet['!ref'])
    partial ||= Boolean(sheet['!fullref']) || range.e.c > range.s.c + maxColumns - 1
    range.e.c = Math.min(range.e.c, range.s.c + maxColumns - 1)
    const csv = utils.sheet_to_csv({ ...sheet, '!ref': utils.encode_range(range) }, { blankrows: false })
    const text = `工作表 ${name}\n${csv}`
    parts.push(text)
    length += text.length
    if (length > stopAt) { partial = true; break }
  }
  return { text: parts.join('\n\n'), partial }
}

async function pdfText(data: Uint8Array, stopAt: number, signal: AbortSignal) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  signal.throwIfAborted()
  const task = getDocument({ data: new Uint8Array(data), disableFontFace: true, useSystemFonts: false })
  let close: Promise<void> | undefined
  const stop = () => { close ??= task.destroy(); void close.catch(() => undefined) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const document = await task.promise
    const pages = Math.min(document.numPages, maxPdfPages)
    let length = 0, partial = pages < document.numPages
    const parts: string[] = []
    for (let i = 1; i <= pages; i++) {
      signal.throwIfAborted()
      const page = await document.getPage(i)
      const content = await page.getTextContent()
      const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
      if (text) { const chunk = `第 ${i} 页\n${text}`; parts.push(chunk); length += chunk.length }
      if (length > stopAt) { partial = true; break }
    }
    return { text: parts.join('\n\n'), partial }
  } finally {
    signal.removeEventListener('abort', stop)
    await (close ?? task.destroy())
  }
}

/** @param name - Stored display filename. @param data - Original file bytes. @param limit - Maximum characters for this turn.
 * @param signal - Owner and media lifetime. @returns Readable content, or an empty excerpt when the format has no accessible text.
 */
export async function ownerDocumentText(name: string, data: Uint8Array, limit: number, signal: AbortSignal): Promise<{ text: string; partial: boolean }> {
  const type = extname(name).toLowerCase()
  let result: { text: string; partial: boolean }
  switch (type) {
    case '.txt': case '.md': case '.csv': case '.tsv':
      result = { text: decodeText(data).trim(), partial: false }; break
    case '.docx': result = { text: wordText(data, limit), partial: false }; break
    case '.xlsx': result = await spreadsheetText(data, limit, signal); break
    case '.pdf': result = await pdfText(data, limit, signal); break
    default: return { text: '', partial: false }
  }
  signal.throwIfAborted()
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(result.text)) return { text: '', partial: false }
  return { text: result.text.slice(0, limit), partial: result.partial || result.text.length > limit }
}
