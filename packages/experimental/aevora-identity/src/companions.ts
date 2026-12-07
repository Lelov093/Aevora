/** Profile-scoped companion selection and trusted routing to native Sessions. */
import { createHash, randomUUID } from 'node:crypto'
import { FiberState, Service, type Context, type Fiber } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MemoryId, MemoryItem } from '@deepseek-ai/dsh-experimental-memory'
import { pluginRecordOf, SessionId, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { defineDomain, type DomainGlobal } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import {
  COMPANION_CHAT_RECORD, ORIGINAL_COMPANION_ID, companionChatOwnerSchema, companionPartnerIdSchema, roleCardDocumentSchema,
  type CompanionChatOwner, type CompanionPartnerId, type RoleCardDocument, type RoleCardValues,
} from './types.ts'

const profileSchema = z.object({
  selected: companionPartnerIdSchema,
  cards: z.array(z.object({
    id: z.uuid().transform(id => brandString<CompanionPartnerId>(id)),
    document: roleCardDocumentSchema,
  }).strict()),
  shares: z.array(z.object({
    partnerId: companionPartnerIdSchema,
    memoryId: z.string().regex(/^[A-Za-z0-9_-]+$/).transform(id => brandString<MemoryId>(id)),
    revision: z.int().positive(),
  }).strict()),
}).strict().refine(({ selected, cards, shares }) => {
  const ids = new Set([ORIGINAL_COMPANION_ID, ...cards.map(card => card.id)])
  const shareKeys = new Set(shares.map(share => `${share.partnerId}:${share.memoryId}`))
  return ids.size === cards.length + 1 && ids.has(selected)
    && shareKeys.size === shares.length && shares.every(share => ids.has(share.partnerId))
}, 'Companion references must name distinct cards in the Profile')

type CompanionProfile = z.infer<typeof profileSchema>

function documentFor(ctx: Context, profile: CompanionProfile, id: CompanionPartnerId): RoleCardDocument | undefined {
  return id === ORIGINAL_COMPANION_ID
    ? ctx.aevoraIdentity.activeDocument()
    : profile.cards.find(card => card.id === id)?.document
}

function preferenceForSession(item: MemoryItem, id: SessionId): boolean {
  const linked = item.sourceEvidence.filter(evidence => evidence.sessionId !== undefined)
  return linked.some(evidence => evidence.sessionId === id && evidence.sourceKind === 'user-confirmation'
    && evidence.confirmationMethod === 'explicit-user')
    && linked.every(evidence => evidence.sessionId === id)
}

/** Refusal from the companion Profile's trusted Host API. */
export class CompanionProfileError extends Error {
  /**
   * @param code - Stable reason for refusing the operation.
   * @param message - Actionable diagnostic.
   */
  constructor(
    readonly code: 'unavailable' | 'unknown-partner' | 'unverified-chat' | 'unsaved-chat' | 'invalid-preference',
    message: string,
  ) {
    super(message)
    this.name = 'CompanionProfileError'
  }
}

/** A dedicated native Session owned by a particular companion. */
export interface CompanionChatBinding {
  readonly partnerId: CompanionPartnerId
  readonly sessionId: SessionId
}

/** Preference fields a companion can use within the user's approved scope. */
export type CompanionPreference = Readonly<Pick<MemoryItem, 'memoryId' | 'revision' | 'content' | 'applicability'>>

/** A companion card prepared for a native Session's creation announcement. */
export interface CompanionChatCreation {
  readonly owner: CompanionChatOwner
  readonly sessionId: SessionId
  readonly document: RoleCardDocument
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Trusted Host controls for companion cards, dedicated chats, and preference sharing. */
    aevoraCompanions: CompanionProfiles
  }
}

/** Routes companion chats through the native Session Controller in one Profile. */
export class CompanionProfiles extends Service {
  static inject = ['aevoraIdentity', 'profileContext', 'storageDomain', 'sessions', 'sessionPersistence', 'sessionController']

  private readonly owner: Fiber
  private readonly profileKey: string
  private store?: DomainGlobal<CompanionProfile>
  private tail = Promise.resolve()
  private creating?: CompanionChatCreation

  /**
   * @param ctx - Host context of the current Profile.
   */
  constructor(ctx: Context) {
    super(ctx, 'aevoraCompanions')
    this.owner = ctx.fiber
    this.profileKey = createHash('sha256').update(ctx.profileContext.dir).digest('hex')
  }

  protected async *[Service.init]() {
    const domain = await this.ctx.storageDomain.open(defineDomain({
      name: `aevora_companions_${this.profileKey}`,
      version: 1,
      global: { schema: profileSchema, initial: { selected: ORIGINAL_COMPANION_ID, cards: [], shares: [] } },
      tables: {},
    }))
    yield async () => {
      await this.tail
      delete this.store
      await domain.close()
    }
    this.store = domain.global
  }

  private activeStore(): DomainGlobal<CompanionProfile> {
    const store = this.store
    if (store === undefined || this.owner.state !== FiberState.ACTIVE) {
      throw new CompanionProfileError('unavailable', 'Aevora companion Profile is unavailable')
    }
    return store
  }

  private serialize<T>(operation: (store: DomainGlobal<CompanionProfile>) => Promise<T>): Promise<T> {
    const result = this.tail.then(() => operation(this.activeStore()))
    this.tail = result.then(() => {}, () => {})
    return result
  }

  /** @returns the current Profile's selected companion identity. */
  selected(): CompanionPartnerId {
    return this.activeStore().get().selected
  }

  private selectedCard() {
    const profile = this.activeStore().get()
    const partnerId = profile.selected
    const document = documentFor(this.ctx, profile, partnerId)
    if (!document) throw new CompanionProfileError('unknown-partner', 'Unknown Aevora companion')
    return { partnerId, active: document.active }
  }

  /** @returns The selected card and its reserved chat address without opening a Session. */
  selectedChatBinding(): CompanionChatBinding & { partnerName: string } {
    const { partnerId, active } = this.selectedCard()
    return { partnerId, sessionId: this.sessionIdFor(partnerId), partnerName: active.displayName }
  }

  /** @returns Only the active name and expression guidance for speaking in an authorized external conversation. */
  selectedVoice(): Pick<RoleCardValues, 'displayName' | 'expression'> {
    const { active } = this.selectedCard()
    return { displayName: active.displayName, expression: active.expression }
  }

  /**
   * Save an additional card under a new identity.
   * @param document - Versioned card and its history.
   * @returns The identity of the saved card.
   */
  addCard(document: RoleCardDocument): Promise<CompanionPartnerId> {
    const card = { id: brandString<CompanionPartnerId>(randomUUID()), document: roleCardDocumentSchema.parse(document) }
    return this.serialize(async (store) => {
      const profile = store.get()
      await store.set({ ...profile, cards: [...profile.cards, card] })
      return card.id
    })
  }

  /**
   * Select a known companion in this Profile.
   * @param id - Partner selected by the user.
   * @returns After the selection is saved.
   */
  select(id: CompanionPartnerId): Promise<void> {
    return this.serialize(async (store) => {
      const profile = store.get()
      if (documentFor(this.ctx, profile, id) === undefined) throw new CompanionProfileError('unknown-partner', 'Unknown Aevora companion')
      if (id !== profile.selected) await store.set({ ...profile, selected: id })
    })
  }

  private sessionIdFor(id: CompanionPartnerId): SessionId {
    const key = createHash('sha256').update(`${this.profileKey}:${id}`).digest('hex').slice(0, 32)
    return SessionId(`session-aevora-companion-${key}`)
  }

  /** @returns The selected companion's own saved events without creating or activating its chat. */
  async readSelectedChat(): Promise<{ sessionId: SessionId; events: readonly SessionEvent[] }> {
    return this.serialize(async store => {
      const partnerId = store.get().selected
      const sessionId = this.sessionIdFor(partnerId)
      const persistence = this.ctx.sessionPersistence
      if (!await persistence.stat(sessionId)) return { sessionId, events: [] }
      await using handle = await persistence.open(sessionId, 'read')
      const { events } = await handle.read(handle.inheritedEventCount)
      const record = events.map(pluginRecordOf).find(row => row?.type === COMPANION_CHAT_RECORD)
      const owner = companionChatOwnerSchema.safeParse(record?.data).data
      if (owner?.partnerId !== partnerId || owner.profileKey !== this.profileKey) {
        throw new CompanionProfileError('unverified-chat', 'The companion chat owner could not be verified')
      }
      return { sessionId, events }
    })
  }

  /**
   * Open or create the named companion's native chat. An existing Session must carry its confirmed owner.
   * @param id - Partner whose chat the user chose to open.
   * @param cwd - Optional directory passed to the native Session Controller on first creation.
   * @returns The verified binding after any creation record is flushed.
   */
  openChat(id: CompanionPartnerId, cwd?: string): Promise<CompanionChatBinding> {
    return this.openOwnedChat(id, this.sessionIdFor(id), cwd)
  }

  /** @returns Whether this Session address belongs to a secondary owner chat of the selected companion. */
  isOwnerChatAddress(id: SessionId): boolean {
    return id.startsWith(this.sessionIdFor(this.selected()) + '-owner-')
  }

  /**
   * Create the selected card's additional desktop conversation, or reopen the same binding attempt.
   * @param partner - Companion displayed to the owner.
   * @param key - Stable binding operation identifier generated by the Host.
   * @returns The verified native Session with its own role-card and owner records.
   */
  openOwnerChat(partner: CompanionPartnerId, key: string): Promise<CompanionChatBinding> {
    const id = SessionId(this.sessionIdFor(partner) + '-owner-' + createHash('sha256').update(key).digest('hex').slice(0, 32))
    return this.openOwnedChat(partner, id)
  }

  private openOwnedChat(id: CompanionPartnerId, sessionId: SessionId, cwd?: string): Promise<CompanionChatBinding> {
    return this.serialize(async (store) => {
      const ctx = this.ctx
      const document = documentFor(ctx, store.get(), id)
      if (document === undefined) throw new CompanionProfileError('unknown-partner', 'Unknown Aevora companion')
      if (ctx.sessions.get(sessionId) === undefined && await ctx.sessionPersistence.stat(sessionId) === undefined) {
        this.activeStore()
        this.creating = { sessionId, owner: { profileKey: this.profileKey, partnerId: id }, document }
        try {
          const created = await ctx.sessionController.create({ sessionId, ...cwd === undefined ? {} : { cwd } })
          if (created.sessionId !== sessionId) {
            throw new CompanionProfileError('unverified-chat', 'The Session Controller did not open the requested companion chat')
          }
        } finally {
          delete this.creating
        }
      }
      const resolved = await ctx.sessionController.resolveAgent(sessionId)
      if ('error' in resolved) throw resolved.error
      const session = resolved.agent.session
      if (this.cardForChat(session)?.partnerId !== id) {
        throw new CompanionProfileError('unverified-chat', 'The companion chat owner could not be verified')
      }
      if (!await ctx.sessions.flush(session)) {
        throw new CompanionProfileError('unsaved-chat', 'The companion chat owner could not be saved')
      }
      this.activeStore()
      return { partnerId: id, sessionId }
    })
  }

  /**
   * Resolve the card of a live, owned companion Session. The selected card can change independently.
   * @param session - Exact live Session presented by the caller.
   * @returns Its owning card, or undefined when ownership cannot be established.
   */
  cardForChat(session: Session): {
    readonly partnerId: CompanionPartnerId
    readonly active: Readonly<RoleCardValues>
    readonly activeVersion: number
  } | undefined {
    if (this.owner.state !== FiberState.ACTIVE || this.ctx.sessions.get(session.id) !== session) return
    const owner = this.ctx.aevoraIdentity.chatOwnerOf(session)
    if (owner?.profileKey !== this.profileKey) return
    const primary = this.sessionIdFor(owner.partnerId)
    if (primary !== session.id && !session.id.startsWith(primary + '-owner-')) return
    const document = documentFor(this.ctx, this.activeStore().get(), owner.partnerId)
    if (document !== undefined) {
      return { partnerId: owner.partnerId, active: { ...document.active }, activeVersion: document.activeVersion }
    }
  }

  /**
   * Resolve the owner reserved for a native creation announcement.
   * @param id - Session being announced by the Agent registry.
   * @returns The pending creation for this exact identity.
   */
  creationFor(id: SessionId): CompanionChatCreation | undefined {
    if (this.owner.state === FiberState.ACTIVE && this.creating?.sessionId === id) return this.creating
  }

  private userPreferences(): readonly MemoryItem[] {
    return this.ctx.get('memory')?.list({ kind: 'preference', scopeKind: 'user', at: Date.now() })
      .filter(item => item.admissionState === 'accepted') ?? []
  }

  /**
   * Save or remove the user's explicit preference share for one companion.
   * @param partnerId - Intended recipient.
   * @param memoryId - User preference chosen by the user.
   * @param enabled - Whether the current revision is approved for this recipient.
   * @returns After the share is saved.
   */
  setPreferenceShare(partnerId: CompanionPartnerId, memoryId: MemoryId, enabled: boolean): Promise<void> {
    return this.serialize(async (store) => {
      const profile = store.get()
      if (documentFor(this.ctx, profile, partnerId) === undefined) {
        throw new CompanionProfileError('unknown-partner', 'Unknown Aevora companion')
      }
      const shares = profile.shares.filter(share => share.partnerId !== partnerId || share.memoryId !== memoryId)
      if (enabled) {
        const preference = this.userPreferences().find(item => item.memoryId === memoryId)
        if (preference === undefined) {
          throw new CompanionProfileError('invalid-preference', 'Only a current confirmed user preference can be shared')
        }
        shares.push({ partnerId, memoryId, revision: preference.revision })
      }
      await store.set({ ...profile, shares })
    })
  }

  /**
   * Read preferences confirmed in the owned chat or explicitly shared to its partner.
   * @param session - Exact live companion Session.
   * @returns Current confirmed preferences for this chat.
   */
  preferencesForChat(session: Session): readonly CompanionPreference[] {
    const owner = this.cardForChat(session)
    if (owner === undefined) return []
    return this.permittedPreferences(owner.partnerId, session.id)
  }

  /** @returns Permitted preferences of the selected companion for an explicitly verified owner conversation. */
  preferencesForSelectedOwner(): readonly CompanionPreference[] {
    const partner = this.selected()
    return this.permittedPreferences(partner, this.sessionIdFor(partner))
  }

  private permittedPreferences(partner: CompanionPartnerId, sessionId: SessionId): readonly CompanionPreference[] {
    const shares = this.activeStore().get().shares.filter(share => share.partnerId === partner)
    return this.userPreferences().filter(item => preferenceForSession(item, sessionId)
      || shares.some(share => share.memoryId === item.memoryId && share.revision === item.revision))
      .map(({ memoryId, revision, content, applicability }) => ({
        memoryId, revision, content, ...applicability === undefined ? {} : { applicability },
      }))
  }
}
