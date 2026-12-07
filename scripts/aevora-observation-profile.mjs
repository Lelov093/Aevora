/** Seed the observation Loader row in the Aevora Profile before the shell starts. */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '../packages/util/atomic-write/src/index.ts'

const { isMap, isSeq, parseDocument } = createRequire(new URL('../packages/boot/plugin-manager/package.json', import.meta.url))('yaml')
const observationId = 'aevora-observation'

function addDefaultEntry(text, moduleName) {
  const document = parseDocument(text, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] })
  if (document.errors.length > 0 || !isSeq(document.contents)) throw new Error('Aevora profile patch must be a YAML sequence')
  const entries = document.contents.items
  const alreadyInserted = entries.some((patch) => {
    if (!isMap(patch)) return false
    const insert = patch.get('insert', true)
    return isSeq(insert) && insert.items.some(row => isMap(row) && row.get('id') === observationId)
  })
  if (alreadyInserted) return text
  // A saved override may already set disabled on this id. Insert its default before overrides apply.
  entries.unshift(document.createNode({ insert: [{ id: observationId, name: moduleName }] }))
  return String(document)
}

if (import.meta.main) {
  const [, , profile, moduleName] = process.argv
  if (!profile || !moduleName) throw new Error('Expected an Aevora profile directory and observation entry module')
  const patch = join(profile, 'cordis.patch.yml')
  await withFileLock(join(profile, 'package.json'), async () => {
    const before = await readFile(patch, 'utf8')
    const after = addDefaultEntry(before, moduleName)
    if (before !== after) await writeFileAtomic(patch, after, { mode: 0o600 })
  })
}
