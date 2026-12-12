/** Host-owned Memory service and durable domain adapter. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import { CONVERSATION_PREFERENCE_POLICY, preferenceDecision, readConversationPreference } from './conversation-preference.ts'
import { personalMaterialFilter, type PersonalMaterial } from './personal-evidence.ts'
import { memoryDomainSpec } from './storage.ts'
import {
  MemoryEvidenceId,
  MemoryId,
  type CandidateMemoryInput,
  type ConfirmedMemoryInput,
  type MemoryConfirmation,
  type MemoryId as MemoryIdType,
  type MemoryItem,
  type MemoryQuery,
  type MemoryUpdate,
} from './types.ts'
import { createMemoryProvider, MemoryNotFoundError, MemoryRevisionConflictError, type MemoryProvider, type MemoryRecordStore } from './provider.ts'

const DEMO_MEMORY_INPUTS: readonly ConfirmedMemoryInput[] = [
  {
    memoryId: MemoryId('aevora-demo-language'), kind: 'fact', content: '用户主要使用中文交流', scope: { kind: 'user' },
    sourceEvidence: [{ evidenceId: MemoryEvidenceId('aevora-demo-language-evidence'), sourceKind: 'user-confirmation', sourceRef: 'aevora-demo', capturedAt: 1, confirmationMethod: 'explicit-user' }], confirmedAt: 1,
  },
  {
    memoryId: MemoryId('aevora-demo-style'), kind: 'preference', content: '用户偏好简洁、直接且可审查的回答', scope: { kind: 'user' },
    sourceEvidence: [{ evidenceId: MemoryEvidenceId('aevora-demo-style-evidence'), sourceKind: 'user-confirmation', sourceRef: 'aevora-demo', capturedAt: 2, confirmationMethod: 'explicit-user' }], confirmedAt: 2,
  },
  {
    memoryId: MemoryId('aevora-demo-constraint'), kind: 'constraint', content: '未经明确授权，不自动向外部服务发送消息', scope: { kind: 'user' },
    sourceEvidence: [{ evidenceId: MemoryEvidenceId('aevora-demo-constraint-evidence'), sourceKind: 'user-confirmation', sourceRef: 'aevora-demo', capturedAt: 3, confirmationMethod: 'explicit-user' }], confirmedAt: 3,
  },
]

/**
 * Create the domain-backed store adapter used by the Host service.
 * @param table - durable Memory table owned by the opened domain.
 * @param retired - content-free identity markers retained across Host restarts.
 * @returns the provider store adapter.
 */
export function createDomainMemoryStore(table: KvTable<MemoryIdType, MemoryItem>, retired?: KvTable<MemoryIdType, true>): MemoryRecordStore {
  return {
    ...(retired && { retired }),
    entries: () => table.entries(),
    get: id => table.get(id),
    put: (id, value) => table.put(id, value),
    delete: id => table.delete(id),
  }
}

/** Host service that owns the durable Memory domain and exposes its provider face. */
export class MemoryService extends TypertRemoteService implements MemoryProvider {
  static inject = ['storageDomain']
  private provider?: MemoryProvider
  private preferenceWrites = Promise.resolve()

  constructor(ctx: Context) { super(ctx, 'memory') }

  async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(memoryDomainSpec)
    try {
      const table = domain.table('memories')
      for (const [key, item] of table.entries()) {
        if (key !== item.memoryId) {
          throw new Error(`memory: stored key '${key}' differs from record id '${item.memoryId}'`)
        }
      }
      const retired = domain.table('retired')
      this.provider = createMemoryProvider(createDomainMemoryStore(table, retired))
      if (process.env.AEVORA_DEMO === '1' && this.provider.getSnapshot().length === 0) {
        for (const input of DEMO_MEMORY_INPUTS) {
          if (!input.memoryId || !retired.get(MemoryId(input.memoryId))) await this.provider.createConfirmed(input)
        }
      }
      this.ctx.effect(() => async () => {
        await this.preferenceWrites
        await domain.close()
      }, 'memory.domainClose')
    } catch (error) {
      await domain.close()
      throw error
    }
  }

  getSnapshot(): readonly MemoryItem[] { return this.requireProvider().getSnapshot() }
  subscribe(listener: () => void): () => void { return this.requireProvider().subscribe(listener) }
  @Remote
  list(query?: MemoryQuery): readonly MemoryItem[] { return this.requireProvider().list(query) }
  @Remote
  get(id: MemoryIdType): MemoryItem | undefined { return this.requireProvider().get(id) }
  @Remote
  async createConfirmed(input: ConfirmedMemoryInput): Promise<MemoryItem> {
    await this.admit(input)
    return this.requireProvider().createConfirmed(input)
  }
  @Remote
  async createCandidate(input: CandidateMemoryInput): Promise<MemoryItem> {
    await this.admit(input)
    return this.requireProvider().createCandidate(input)
  }
  @Remote
  async confirm(id: MemoryIdType, expectedRevision: number, confirmation: MemoryConfirmation): Promise<MemoryItem> {
    const prior = this.requireProvider().get(id)
    if (prior) await this.admit(prior)
    await this.admit(confirmation)
    return this.requireProvider().confirm(id, expectedRevision, confirmation)
  }
  @Remote
  reject(id: MemoryIdType, expectedRevision: number, reason: string): Promise<MemoryItem> {
    return this.requireProvider().reject(id, expectedRevision, reason)
  }
  @Remote
  async update(id: MemoryIdType, expectedRevision: number, change: MemoryUpdate): Promise<MemoryItem> {
    const prior = this.requireProvider().get(id)
    if (prior) await this.admit({ ...prior, ...change, sourceEvidence: change.sourceEvidence ?? prior.sourceEvidence })
    return this.requireProvider().update(id, expectedRevision, change)
  }
  @Remote
  forget(id: MemoryIdType, expectedRevision: number): Promise<MemoryItem> { return this.requireProvider().forget(id, expectedRevision) }
  @Remote
  recall(id: MemoryIdType, expectedRevision: number): Promise<MemoryItem> { return this.requireProvider().recall(id, expectedRevision) }
  @Remote
  setPinned(id: MemoryIdType, expectedRevision: number, pinned: boolean): Promise<MemoryItem> {
    return this.requireProvider().setPinned(id, expectedRevision, pinned)
  }
  @Remote
  delete(id: MemoryIdType, expectedRevision: number): Promise<boolean> { return this.requireProvider().delete(id, expectedRevision) }

  /**
   * Learn a standing preference from a committed local owner message. Only
   * explicit corrections with one eligible target supersede an earlier revision.
   * @param session - Live owner Session containing the evidence.
   * @param seq - Admitted user-message position.
   * @returns After any applicable preference has committed.
   */
  async learnConversationPreference(session: Session, seq: SessionSeq): Promise<void> {
    const sessions = this.ctx.get('sessions')
    const event = session.eventAt(seq)
    if (sessions?.get(session.id) !== session || event?.type !== 'user/message'
      || event.sourceEventSeqs?.length || event.surfaceOp !== 'append') return
    const { source, content, id } = event.data
    if (source.kind !== 'user' || !('rpcId' in source) || 'principal' in source || 'aevoraOwnerQq' in source
      || content.length !== 1 || content[0]?.type !== 'text') return
    const statement = content[0].text
    if (!readConversationPreference(statement)) return
    const evidence = {
      evidenceId: MemoryEvidenceId(`conversation-${id}`),
      sourceRef: `session:${session.id}:${seq}`,
      sessionId: session.id,
      eventSeq: seq,
      capturedAt: event.time,
    } as const
    const decide = () => {
      if (sessions.get(session.id) !== session || session.eventAt(seq) !== event) return
      const items = this.getSnapshot()
      const alreadyUsed = (source: { evidenceId: string }) => source.evidenceId === evidence.evidenceId
      if (items.some(item => item.sourceEvidence.some(alreadyUsed)
        || item.revisionHistory?.some(revision => revision.sourceEvidence.some(alreadyUsed)))) return
      const decision = preferenceDecision(items, statement, Date.now())
      if (decision?.kind === 'update' && decision.previous.updatedAt > event.time) return
      return decision
    }
    const write = this.preferenceWrites.then(async () => {
      const plan = decide()
      if (!plan) return
      if (!await sessions.flush(session)) throw new Error('Memory requires persisted conversation evidence')
      const proposed = { ...plan.preference, kind: 'preference', scope: { kind: 'user' }, policyVersion: CONVERSATION_PREFERENCE_POLICY } as const
      const confirmed = { ...plan.preference, sourceEvidence: [{ ...evidence, sourceKind: 'user-confirmation' as const,
        confirmationMethod: 'explicit-user' as const }], confirmedAt: event.time }
      const candidate = { ...proposed, sourceEvidence: [{ ...evidence, sourceKind: 'session-event' as const }] }
      await this.admit(plan.kind === 'review' ? candidate : plan.kind === 'update' ? { ...plan.previous, ...confirmed } : confirmed)
      const current = decide()
      if (!current || current.kind !== plan.kind) return
      const provider = this.requireProvider()
      if (current.kind === 'review') await provider.createCandidate(candidate)
      else if (current.kind === 'create') await provider.createConfirmed({ ...proposed, ...confirmed })
      else if (plan.kind === 'update' && current.previous.memoryId === plan.previous.memoryId
        && current.previous.revision === plan.previous.revision) {
        try {
          await provider.update(current.previous.memoryId, current.previous.revision, confirmed)
        } catch (error) {
          if (!(error instanceof MemoryRevisionConflictError || error instanceof MemoryNotFoundError)) throw error
          // The queued write lost its target. Never apply the older message to a newer owner edit.
          const latest = decide()
          if (latest?.kind === 'update' && latest.previous.memoryId === current.previous.memoryId
            && latest.previous.revision === current.previous.revision) throw error
        }
      }
    })
    this.preferenceWrites = write.then(() => undefined, () => undefined)
    await write
  }

  private async admit(item: PersonalMaterial) {
    const eligible = await personalMaterialFilter(this.ctx, [item])
    if (!eligible(item)) throw Error('MEMORY_SOURCE_RESTRICTED')
  }

  private requireProvider(): MemoryProvider {
    if (this.provider === undefined) throw new Error('memory service is not initialized')
    return this.provider
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host-owned confirmed Memory provider. */
    memory: MemoryService
  }
}
