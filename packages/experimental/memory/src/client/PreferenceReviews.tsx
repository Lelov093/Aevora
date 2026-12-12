/** Revision-aware decisions for competing conversation preferences on the Memory page. */
import { useEffect, useMemo, useState } from 'react'
import { conversationPreferences } from '../conversation-preference.ts'
import { MemoryEvidenceId, type MemoryItem } from '../types.ts'
import type { MemoryProvider } from '../provider.ts'
import type { MemoryKey } from './locales.ts'
import css from './MemoryPage.module.css'

interface ReviewProps extends Pick<MemoryProvider, 'confirm' | 'reject' | 'forget'> {
  snapshot: readonly MemoryItem[]
  t: (key: MemoryKey) => string
  reload: () => Promise<void>
  disabled: boolean
}

/**
 * @param props - Current records and individual Host actions guarded by their displayed revisions.
 * @returns The unresolved groups, or a retry action when their state is uncertain.
 */
export function PreferenceReviews({ snapshot, t, confirm, reject, forget, reload, disabled }: ReviewProps) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const { reviews } = useMemo(() => conversationPreferences(snapshot, Date.now()), [snapshot])
  useEffect(() => {
    let active = true
    void reload().catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [reload])

  async function run(action: () => Promise<unknown>) {
    setPending(true)
    try {
      await action()
      setFailed(false)
    } catch (error) {
      // A committed mutation can be followed by a failed reload. Refresh before allowing another decision.
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  function accept(item: MemoryItem) {
    const now = Date.now()
    return confirm(item.memoryId, item.revision, {
      confirmedAt: now,
      sourceEvidence: [{
        evidenceId: MemoryEvidenceId(`preference-${item.memoryId}-${item.revision}`),
        sourceKind: 'user-confirmation', confirmationMethod: 'explicit-user',
        sourceRef: 'ui:memory-page', capturedAt: now,
      }],
    })
  }

  if (!reviews.length && !failed) return null
  const locked = disabled || pending || failed
  return (
    <section className={css.reviews} aria-label={t('reviewTitle')} aria-busy={pending}>
      {failed && <div className={css.reviewRow}>
        <span role="alert">{t('reviewFailed')}</span>
        <button type="button" className={css.choice} disabled={pending || disabled} onClick={() => void run(reload)}>{t('refresh')}</button>
      </div>}
      {reviews.length > 0 && <>
        <h2>{t('reviewTitle')}</h2>
        <p>{t('reviewHelp')}</p>
        {reviews.map(({ items }) => (
          <ul className={css.versions} key={items[0]!.memoryId}>
            {items.map(item => {
              const proposal = item.admissionState === 'candidate'
              return (
                <li key={item.memoryId} className={css.reviewRow}>
                  <div className={css.version}>
                    <span>{item.applicability} · {t(proposal ? 'pendingPreference' : 'savedPreference')} · {t('revision')} {item.revision}</span>
                    <div>{item.content}</div>
                  </div>
                  {proposal && items.length === 1 && <button type="button" className={css.choice} data-primary=""
                    disabled={locked} onClick={() => void run(() => accept(item))}>{t('confirmProposal')}</button>}
                  <button type="button" className={css.choice} disabled={locked}
                    onClick={() => void run(() => proposal ? reject(item.memoryId, item.revision, 'owner-declined-preference')
                      : forget(item.memoryId, item.revision))}>{t(proposal ? 'dismissProposal' : 'forgetPreference')}</button>
                </li>
              )
            })}
          </ul>
        ))}
      </>}
    </section>
  )
}
