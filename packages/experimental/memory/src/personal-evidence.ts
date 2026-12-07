/** Purpose-specific source checks supplied by the Profile that owns the referenced records. */
import type { Context } from '@deepseek-ai/cordis'

export interface PersonalSource { sessionId?: string | undefined; eventSeq?: number | undefined; sourceRef?: string | undefined }
export interface PersonalMaterial { sourceEvidence: readonly PersonalSource[]; relations?: readonly { sourceEvidence: readonly PersonalSource[] }[] | undefined }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** @mode parallel @param sources - Source references from one admission batch. @param exclude - Exclude this reference from personal use. */
    'memory/check-personal-sources'(sources: readonly PersonalSource[], exclude: (source: PersonalSource) => void): void | Promise<void>
  }
}

/** Check originals and relation evidence together before writing a personal candidate or packing a request. */
export async function personalMaterialFilter(ctx: Context, materials: readonly PersonalMaterial[]) {
  const sources = materials.flatMap(item => [...item.sourceEvidence, ...(item.relations ?? []).flatMap(relation => relation.sourceEvidence)])
  const excluded = new Set(sources.filter(source => source.sourceRef?.startsWith('qq-external:')))
  if (sources.length) await ctx.parallel('memory/check-personal-sources', sources, source => { excluded.add(source) })
  return (item: PersonalMaterial) => item.sourceEvidence.every(s => !excluded.has(s))
    && (item.relations ?? []).every(relation => relation.sourceEvidence.every(s => !excluded.has(s)))
}
