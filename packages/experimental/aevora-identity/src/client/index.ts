/** Aevora character-card Settings page. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { ROLE_CARD_NAMESPACE, roleCardDocumentFrom, roleCardSessionSnapshotSchema } from '../types.ts'
import { createRoleCardController, type RoleCardInjected } from './controller.ts'
import { en, zh, type AevoraIdentityKey } from './locales.ts'
import { RoleCardPage } from './RoleCardPage.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Aevora Identity character-card Settings copy. */
    'settings.aevoraIdentity': AevoraIdentityKey
  }
}

/** Locale namespace owned by this page. */
export const NS = 'settings.aevoraIdentity'

/** Client services needed for the Settings page and its shared form mirror. */
export const inject = ['configForms', 'locale', 'slots']

/** The effective character's name and version, suitable for a compact presence surface. */
export interface EffectiveRoleCard {
  readonly displayName: string
  readonly version: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Resolve the display identity from the same character-card inputs as the Host prompt. */
    aevoraRoleCard: {
      /** @param projection - Session's Identity projection. @returns Display identity once known. */
      effective(projection: unknown): EffectiveRoleCard | undefined
      /** @param listener - Observer of the active role card. @returns Unsubscribe function. */
      subscribe(listener: () => void): () => void
    }
  }
}

/** Mount the Aevora character-card page while its Host Settings namespace is served.
 * @param ctx - Client context that owns the shared Settings form and slot services.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'aevora-identity: dictionaries')
  const form = ctx.configForms.get(ROLE_CARD_NAMESPACE)
  ctx.provide('aevoraRoleCard', {
    effective(projection) {
      const captured = roleCardSessionSnapshotSchema.safeParse(projection)
      if (captured.success) return { displayName: captured.data.values.displayName, version: captured.data.roleCardVersion }
      const current = form.getSnapshot()
      if (projection !== null || current.status !== 'ready') return undefined
      const card = roleCardDocumentFrom(current.value)
      return { displayName: card.active.displayName, version: card.activeVersion }
    },
    subscribe: form.subscribe.bind(form),
  })
  ctx.effect(
    () => ctx.configForms.whileServed(
      [ROLE_CARD_NAMESPACE],
      () => ctx.slots.inject('settings.section', () => {
        const controller = createRoleCardController(ctx)
        const t = ctx.locale.bind(NS)
        const disposeSlot = ctx.slots.register({
          name: 'settings.section', id: 'aevora-identity', order: 10, label: () => t('title'), locale: NS,
          inject: () => controller as RoleCardInjected,
        }, RoleCardPage)
        return () => { disposeSlot(); controller.dispose() }
      }),
    ),
    'aevora-identity: settings page',
  )
}
