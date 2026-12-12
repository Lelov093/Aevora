/** Dated entries and recall choices from the selected companion's saved chat. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { Button, Checkbox, QuestionDialog } from './AevoraControls.tsx'
import { IconUserOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DiaryPage } from '../diary-record.ts'
import { DiaryRow, submitDiaryQuestion } from './CompanionDiary.tsx'
import type { AevoraControlKey } from './locales.ts'
import css from './CompanionDiary.module.css'
import { CompanionHome, type CompanionTools } from './CompanionPages.tsx'

type Label = (key: AevoraControlKey, params?: Record<string, string>) => string
type LibraryEntry = DiaryPage & { contextEnabled: boolean; contextRevision: number }
type Library = { sessionId: SessionId; entries: LibraryEntry[] }
type Selection = { sessionId: SessionId; page: DiaryPage; paragraph: number }
interface LibraryProps {
  label: Label
  load(): Promise<Library>
  open(selection: Selection): void
  writeToday(sessionId: SessionId): Promise<void>
  setContext(sessionId: SessionId, entryId: string, expectedRevision: number, enabled: boolean): Promise<{ enabled: boolean; revision: number }>
}

/** @param props - Saved entries and navigation to their owning chat. @returns The diary main panel. */
export function DiaryLibrary({ label, load, open, writeToday, setContext }: LibraryProps) {
  const [library, setLibrary] = useState<Library>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<'writing' | 'saving'>()
  const pending = useRef(false)
  const [notice, setNotice] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLibrary(undefined)
    setFailed(false)
    void load().then(result => {
      if (!controller.signal.aborted) setLibrary(result)
    }, () => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [load, revision])
  async function change(action: 'writing' | 'saving', task: () => Promise<void>): Promise<void> {
    if (pending.current) return
    pending.current = true
    setBusy(action)
    setNotice('')
    try {
      await task()
    } catch (error) {
      setNotice(action === 'writing' ? error instanceof Error ? error.message : label('diaryError') : label('diaryContextError'))
      setLibrary(undefined)
      reload(n => n + 1)
    } finally {
      pending.current = false
      setBusy(undefined)
    }
  }
  const dates = new Map<string, LibraryEntry[]>()
  for (const entry of (library?.entries ?? []).toSorted((a, b) => Date.parse(b.writtenAt) - Date.parse(a.writtenAt))) {
    const day = new Date(entry.writtenAt).toLocaleDateString(undefined, { dateStyle: 'long' })
    const group = dates.get(day)
    if (group) group.push(entry)
    else dates.set(day, [entry])
  }
  return <section aria-label={label('diaryTitle')}>
    <div className={css.libraryHeader}><h2>{label('diaryEntries')}</h2>
      {library && !failed && <Button disabled={!!busy} onClick={() => void change('writing', async () => {
        await writeToday(library.sessionId)
        setLibrary(undefined)
        reload(n => n + 1)
      })}>{label(busy === 'writing' ? 'diaryWriting' : 'diaryWriteToday')}</Button>}
    </div>
    {library && !failed && <p className={css.libraryHint}>{label('diaryTodayHint')}</p>}
    {notice && <p role="alert">{notice}</p>}
    {failed ? <div role="alert">{label('diaryLoadError')} <Button onClick={() => reload(n => n + 1)}>{label('refresh')}</Button></div>
      : !library ? <p role="status">{label('loading')}</p>
      : dates.size === 0 ? <p>{label('diaryEmpty')}</p> : null}
    {library && !failed && Array.from(dates, ([day, pages]) => <section key={day} className={css.day}>
      <h3>{day}</h3>
      {pages.map(page => {
        const hour = new Date(page.writtenAt).getHours()
        const period = hour < 6 ? 'diaryDawn' : hour < 12 ? 'diaryMorning' : hour < 18 ? 'diaryAfternoon' : 'diaryEvening'
        return <DiaryRow key={page.id} node={{ data: page }} label={label} writtenTime={label(period)}
          openParagraph={paragraph => open({ sessionId: library.sessionId, page, paragraph })}
          memoryControl={<div className={css.memoryChoice}><Checkbox label={label('diaryContext')} checked={page.contextEnabled} disabled={!!busy}
            onChange={enabled => void change('saving', async () => {
              const saved = await setContext(library.sessionId, page.id, page.contextRevision, enabled)
              setLibrary(current => current?.sessionId === library.sessionId ? { ...current, entries: current.entries.map(entry =>
                entry.id === page.id ? { ...entry, contextEnabled: saved.enabled, contextRevision: saved.revision } : entry) } : current)
            })} /></div>} />
      })}
    </section>)}
  </section>
}

/** @param ctx - Main panel, chat navigation and authenticated Remote. @param label - Companion dictionary. @param tools - Settings available when the workspace opens. */
export function installDiaryLibrary(ctx: Context, label: Label, tools: () => CompanionTools): void {
  const panel = 'aevora-diary' as MainPanelId
  const selection = createSnapshotStore<Selection | undefined>(undefined)
  const load = async (): Promise<Library> => {
    const result = await ctx.remote.aevoraControl.listDiary()
    if (!result.ok) throw result.error
    return result.value
  }
  const open = (item: Selection): void => {
    selection.set(item)
    ctx.uiWorkspace.openSession(item.sessionId)
  }
  const writeToday = (sessionId: SessionId) => submitDiaryQuestion(ctx, sessionId, '/aevora-diary today', label)
  const setContext: LibraryProps['setContext'] = async (sessionId, entryId, expectedRevision, enabled) => {
    const result = await ctx.remote.aevoraControl.setDiaryContext(sessionId, entryId, expectedRevision, enabled)
    if (!result.ok) throw Error(result.error.message)
    return result.value
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panel, inject: () => ({ label, load, open, writeToday, setContext, tools: tools() }),
  }, function CompanionWorkspace({ tools, ...library }: LibraryProps & { tools: CompanionTools }) {
    return <CompanionHome tools={tools} t={library.label}><DiaryLibrary {...library} /></CompanionHome>
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panel, order: 21, label: () => label('diaryNav'),
  }, ({ size }) => <IconUserOutlineRegular size={size} aria-hidden="true" />))
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay', id: 'aevora-diary-question', inject: sessionId => ({ sessionId }),
  }, function DiaryQuestion({ sessionId }) {
    const item = useSyncExternalStore(selection.subscribe, selection.getSnapshot)
    if (!item || item.sessionId !== sessionId) return null
    const close = () => { if (selection.getSnapshot() === item) selection.set(undefined) }
    return <QuestionDialog title={label('diaryReply')} closeLabel={label('diaryClose')} onClose={close}>
      <DiaryRow key={item.page.id + ':' + item.paragraph} label={label} node={{ data: item.page }} paragraph={item.paragraph}
        submit={async line => { await submitDiaryQuestion(ctx, sessionId, line, label); close() }} />
    </QuestionDialog>
  }))
}
