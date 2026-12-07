/** Aevora Identity Host service, versioned role-card document, and Session snapshot. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import { appendPluginRecord } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { CompanionProfiles } from './companions.ts'
import { roleCardProjection } from './projection.ts'
import {
  COMPANION_CHAT_RECORD, ROLE_CARD_NAMESPACE, ROLE_CARD_SNAPSHOT_RECORD, renderRoleCard, roleCardDocumentFrom,
  roleCardSessionSnapshotSchema, type CompanionChatOwner, type RoleCardDocument, type RoleCardSessionSnapshot,
} from './types.ts'
import { RoleCardConfig } from './role-card.ts'

/** Cordis plugin name. */
export const name = 'aevora-identity'

/** Host services required for Settings, prompt assembly, Session snapshots, and Agent lifecycle. */
export const inject = ['settings', 'systemPrompt', 'sessionProjections', 'agents']

/** Host configuration schema exposed through the Settings namespace. */
export const Config = RoleCardConfig

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Aevora Identity service owning the active role card and Session snapshot Projection. */
    aevoraIdentity: AevoraIdentityService
  }
}

/** Owns the Aevora role-card Settings document and its Session snapshot Projection. */
export class AevoraIdentityService extends Service {
  static inject = inject
  static Config = RoleCardConfig

  private projection!: ProjectionHandle<import('./projection.ts').RoleCardProjectionState>

  /**
   * @param ctx - Host context that owns the existing DSH services.
   * @param config - resolved role-card Settings configuration.
   */
  constructor(ctx: Context, _config: RoleCardConfig) {
    super(ctx, 'aevoraIdentity')
  }

  protected async [Service.init](): Promise<void> {
    this.projection = await this.ctx.sessionProjections.register(roleCardProjection)
    this.ctx.effect(() => this.ctx.settings.configure({ auto: false }, this.ctx.fiber), 'aevora-identity: settings presentation')
    this.ctx.effect(() => this.ctx.systemPrompt.section({
      name: 'aevora:identity',
      order: this.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') - 1,
      text: (context: AssembleContext) => this.promptText(context),
    }), 'aevora-identity: system prompt')
    this.ctx.on('agent/created', ({ agent, source }) => {
      if (source !== 'startup' && source !== 'clear') return
      const companions = this.ctx.get('aevoraCompanions')
      const creation = source === 'startup' ? companions?.creationFor(agent.session.id) : undefined
      if (creation !== undefined) appendPluginRecord(agent.session, COMPANION_CHAT_RECORD, creation.owner)
      const card = creation?.document ?? companions?.cardForChat(agent.session)
      appendPluginRecord(agent.session, ROLE_CARD_SNAPSHOT_RECORD, this.captureSnapshot(card))
    })
    this.ctx.plugin(CompanionProfiles)
  }

  /** Read the active versioned document from the existing Settings service.
   * @returns the active role-card document, with legacy fields migrated in memory.
   */
  activeDocument(): RoleCardDocument {
    const descriptor = this.ctx.settings.describe().find(item => String(item.ns) === ROLE_CARD_NAMESPACE)
    return roleCardDocumentFrom(descriptor?.value)
  }

  /** Read the immutable role-card snapshot captured for one Session.
   * @param session - Session whose Projection is read.
   * @returns captured snapshot, or undefined before a creation snapshot exists.
   */
  snapshotOf(session: Session): RoleCardSessionSnapshot | undefined {
    return this.projection.stateOf(session).snapshot ?? undefined
  }

  /**
   * Read the recorded owner through the Session projection.
   * @param session - Session with recovered Identity projection.
   * @returns Its persisted companion chat owner when one was recorded.
   */
  chatOwnerOf(session: Session): CompanionChatOwner | undefined {
    return this.projection.stateOf(session).companion ?? undefined
  }

  /** Capture the current active role-card version for a newly created Session.
   * @param document - Card chosen for the Session, defaulting to the original Settings card.
   * @returns validated immutable Session snapshot payload.
   */
  captureSnapshot(document: Pick<RoleCardDocument, 'active' | 'activeVersion'> = this.activeDocument()): RoleCardSessionSnapshot {
    return roleCardSessionSnapshotSchema.parse({
      schemaVersion: 1,
      roleCardVersion: document.activeVersion,
      lifecycle: 'active',
      values: document.active,
      capturedAt: Date.now(),
    })
  }

  private promptText(context: AssembleContext): string {
    const agent = this.agentForScope(context.scope)
    if (agent === undefined) return renderRoleCard(this.activeDocument().active)
    const companion = this.ctx.get('aevoraCompanions')?.cardForChat(agent.session)
    if (companion !== undefined) {
      const { active, activeVersion } = companion
      return `${renderRoleCard(active)}\n\nRole card revision: ${activeVersion}.`
    }
    return renderRoleCard(this.snapshotOf(agent.session)?.values ?? this.activeDocument().active)
  }

  private agentForScope(scope: object | undefined): Agent | undefined {
    if (scope === undefined) return undefined
    return this.ctx.agents.list().find(agent => agent === scope)
  }
}

export type { CompanionChatOwner, CompanionPartnerId, RoleCardValues } from './types.ts'
export {
  COMPANION_CHAT_RECORD, ORIGINAL_COMPANION_ID, ROLE_CARD_NAMESPACE, ROLE_CARD_SNAPSHOT_RECORD, renderRoleCard, roleCardDocumentFrom,
  roleCardValuesFrom, roleCardValuesSchema, roleCardSessionSnapshotSchema,
} from './types.ts'
export type { RoleCardDocument, RoleCardSessionSnapshot } from './types.ts'
export { RoleCardConfig } from './role-card.ts'
export { CompanionProfileError, CompanionProfiles, type CompanionChatBinding, type CompanionPreference } from './companions.ts'

export default AevoraIdentityService
