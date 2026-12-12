/** Successful scheduled readings saved in the selected companion's original chat. */
import type { Context } from '@deepseek-ai/cordis'
import { appendPluginRecord, pluginRecordOf, type Session, type SessionSeq } from '@deepseek-ai/dsh-session'
import { z } from 'zod'

/** A silent receipt for one completed GET, shared by the activity and diary. */
export const ACTIVITY_READING = 'plugin:aevora-control/activity-reading' as const

/** Only the excerpt actually retained by the reader may reach a diary request. */
export const activityReading = z.object({
  activityId: z.uuid(), occurrence: z.iso.datetime(), startedAfterSeq: z.int().nonnegative(),
  readAt: z.iso.datetime(), source: z.url({ protocol: /^https?$/ }), excerpt: z.string().trim().min(1).max(512),
  research: z.strictObject({
    question: z.string().min(1).max(512), keyword: z.string().max(120), condition: z.string().max(300),
    offset: z.int().nonnegative(), matched: z.boolean(),
  }).optional(),
})

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Successful reading in the companion's own chat, keyed by activity and scheduled occurrence. */
    'plugin:aevora-control/activity-reading': z.infer<typeof activityReading>
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Offer one durably saved reading to an independently authorized diary writer.
     * @param session - Original companion chat.
     * @param seq - Sequence of the reading receipt.
     * @param startedAfterSeq - Session position captured before starting the GET.
     * @mode emit
     */
    'aevora/activity-reading-saved'(session: Session, seq: SessionSeq, startedAfterSeq: number): void
  }
}

/**
 * Save the actual excerpt after the activity has confirmed its successful read and authorization.
 * @param ctx - Host services for the current Profile.
 * @param session - Original partner chat captured by the activity.
 * @param reading - Source, excerpt, completion time and Session position before the GET.
 * @returns The persisted reading receipt reused by sharing and diary writing.
 */
export async function saveActivityReading(ctx: Context, session: Session, reading: z.infer<typeof activityReading>): Promise<SessionSeq> {
  const companions = ctx.get('aevoraCompanions')
  const sessions = ctx.get('sessions')
  if (!companions || !sessions || sessions.get(session.id) !== session
    || companions.cardForChat(session)?.partnerId !== companions.selected()) {
    throw new Error('Reading belongs to a different companion or chat')
  }
  let data = activityReading.parse(reading)
  let seq: SessionSeq | undefined
  for (const event of session.snapshotEvents()) {
    const record = pluginRecordOf(event)
    if (record?.type !== ACTIVITY_READING) continue
    const saved = activityReading.parse(record.data)
    if (saved.activityId === data.activityId && saved.occurrence === data.occurrence) {
      seq = event.seq
      data = saved
      break
    }
  }
  seq ??= appendPluginRecord(session, ACTIVITY_READING, data)
  if (!await sessions.flush(session)) throw new Error('Could not confirm the saved reading in the original companion chat')
  if (!data.research) ctx.emit('aevora/activity-reading-saved', session, seq, data.startedAfterSeq)
  return seq
}
