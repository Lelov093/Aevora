/** Browser entry for the Aevora-specific Plugins page tab. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-experimental-conscious-ocean/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { AevoraPluginsTab } from './AevoraPluginsTab.tsx'
import type { CompanionActivityApi } from './CompanionActivityPanel.tsx'
import type { GrowthApi } from './GrowthPanel.tsx'
import { createUsageApi } from './usage-api.ts'
import type { MissionApi } from './MissionDirectory.tsx'
import { installMissionCard } from './MissionCard.tsx'
import type { PetControls } from './pet-modes.ts'
import type { AevoraPanelApis } from './CompanionPages.tsx'
import { desktopObservationApi } from './ExternalObservationPanel.tsx'
import { KeyFrameDialog } from './KeyFrameDialog.tsx'
import type { EdgeReviewPanelApi } from './EdgeReviewPanel.tsx'
import { TextCompanionDialog, type TextCompanionView } from './TextCompanionDialog.tsx'
import { discoveryNavigation, type DiscoveryTarget } from './discovery-navigation.ts'
import { installCompanionMessageRow } from './companion-message.tsx'
import { installCompanionDiaryRow } from './CompanionDiary.tsx'
import aevoraRemote from '@deepseek-ai/dsh-experimental-aevora-control/remote'
import type { QqSocialApi } from './QqSocialPanel.tsx'
import { installQqOwnerRows } from './qq-owner-message.tsx'
import type { ReadingActivityApi } from './ReadingActivityPanel.tsx'
import { installDiaryLibrary } from './DiaryLibrary.tsx'
import { installDouyinShareCorrectionRow } from './douyin-share-correction.tsx'
import { observeWindowPlugin } from './controller.ts'
import { en, zh, type AevoraControlKey } from './locales.ts'
import { DesktopPetSessions, type DesktopPetBridge, type DesktopPetSettings, type PetObservationDialog } from './pet-session.ts'
import type { CompanionMessage } from '../companion-message.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Aevora Plugins tab copy. */
    'settings.aevoraControl': AevoraControlKey
  }
}

/** Locale namespace owned by the Aevora Plugins tab. */
export const NS = 'settings.aevoraControl'

/** Services required by the existing Plugins page and its Remote control. */
export const inject = ['slots', 'locale', 'remote', 'remote.pluginManager', 'remoteAccess']

function installDesktopPet(scope: ClientContext, bridge: DesktopPetBridge, completionText: () => string,
  revealCompanion: (message: CompanionMessage | undefined) => void,
  attachControls: (controls: PetControls) => () => void,
  observations?: PetObservationDialog, edgeReview?: EdgeReviewPanelApi): void {
  const form = scope.configForms.get<DesktopPetSettings>('aevora-control')
  scope.effect(() => {
    let mounted: (() => void | Promise<void>) | undefined
    let releasing: Promise<void> | undefined
    let disposed = false
    const detach = (): Promise<void> | undefined => {
      if (mounted === undefined) return releasing
      const unmount = mounted
      mounted = undefined
      const release = Promise.resolve(unmount())
      releasing = release
      void release.then(() => {
        releasing = undefined
        sync()
      }, (error: unknown) => {
        releasing = undefined
        scope.logger.error(error)
      })
      return release
    }
    const sync = (): void => {
      if (disposed) return
      const snapshot = form.getSnapshot()
      if (snapshot.status !== 'ready' || snapshot.value?.petEnabled !== true) { void detach(); return }
      if (mounted !== undefined || releasing !== undefined) return
      const companion = scope.plugin((petScope: ClientContext) => {
        const pet = new DesktopPetSessions(petScope, bridge, completionText, observations, revealCompanion)
        petScope.effect(() => attachControls(pet.controls), 'aevora-control: pet device controls')
        petScope.provide('aevoraPetObservationVoice', {
          announceObservation: (announcement, signal) => pet.announceObservation(announcement, signal),
          reviewNote: (sessionId, id) => pet.reviewNote(sessionId, id),
          announceReview: (sessionId, summary, signal) => pet.announceReview(sessionId, summary, signal),
        })
        if (edgeReview !== undefined) petScope.effect(() => {
          let speech: AbortController | undefined
          const off = edgeReview.subscribe((message) => {
            speech?.abort()
            speech = undefined
            if (message === null) return
            const cancellation = new AbortController()
            speech = cancellation
            void pet.announceReview(message.sessionId, message.summary, cancellation.signal).catch((error: unknown) => {
              if (!cancellation.signal.aborted) petScope.logger.error(error)
            })
          })
          return () => { off(); speech?.abort() }
        }, 'aevora-control: Edge review speaker')
        petScope.effect(() => {
          const update = (): void => { pet.setTheme(document.body.dataset.dsTheme) }
          const observer = new MutationObserver(update)
          observer.observe(document.body, { attributeFilter: ['data-ds-theme'] })
          update()
          return () => { observer.disconnect() }
        }, 'aevora-control: desktop pet appearance')
        petScope.inject(['aevoraRoleCard'], (identityScope: ClientContext) => {
          identityScope.effect(() => pet.useIdentity(identityScope.aevoraRoleCard), 'aevora-control: desktop pet role card')
        })
        petScope.inject(['voiceCompanion'], (voiceScope: ClientContext) => {
          voiceScope.effect(() => pet.useVoice(voiceScope.voiceCompanion), 'aevora-control: desktop pet voice')
        })
        petScope.effect(() => () => pet.dispose(), 'aevora-control: enabled desktop pet')
      })
      mounted = () => companion.dispose()
    }
    const off = form.subscribe(sync)
    sync()
    return async () => { disposed = true; off(); await detach() }
  }, 'aevora-control: desktop pet preferences')
}

/** Register the Aevora tab while DSH exposes profile plugin management. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'aevora-control: dictionaries')
  const observationEnabled = createSnapshotStore(false)
  const t = ctx.locale.bind(NS)
  const discoveryFocus = createSnapshotStore<DiscoveryTarget | undefined>(undefined)
  let discovery: ReturnType<typeof discoveryNavigation> | undefined
  const revealCompanion = (message: CompanionMessage | undefined) => {
    if (discovery) discovery.pet(message)
    else discoveryFocus.set(message && { id: message.id, sessionId: message.sessionId })
  }
  ctx.inject(['uiConversation', 'layout', 'uiSession'], scope => installCompanionMessageRow(scope, discoveryFocus, t))
  ctx.inject(['uiConversation'], scope => installQqOwnerRows(scope, t, async (session, message, index, playback, signal) => {
    const result = await scope.remote.aevoraControl.readOwnerQqFile(session, message, index, playback, signal)
    if (!result.ok) throw Error(result.error.message)
    return result.value
  }))
  ctx.inject(['connection'], async scope => {
    const release = await scope.remote.$mount(aevoraRemote)
    scope.effect(() => release, 'aevora-control: companion Remote')
  })
  ctx.inject(['remote.aevoraControl'], scope => {
    scope.provide('aevoraRecallPreview', async (current, source, revision, signal) => {
      const result = await scope.remote.aevoraControl.previewRecallImpact(current, source, revision, signal)
      if (!result.ok) throw result.error
      return result.value
    })
  })
  const panelApis = createSnapshotStore<AevoraPanelApis>({})
  ctx.inject(['remote.aevoraControl', 'uiWorkspace', 'uiConversation'], scope => {
    const remote = scope.remote.aevoraControl
    const missions: MissionApi = {
      async list() {
        const response = await remote.missionDirectory()
        if (!response.ok) throw response.error
        return response.value
      },
      async read(id) {
        const response = await remote.readMission(id)
        if (!response.ok) throw response.error
        return response.value
      },
      async change(change) {
        const response = await remote.changeMission(change)
        if (!response.ok) throw response.error
        return response.value
      },
      async usage(id, signal) {
        const response = await remote.readUsage(id, signal)
        if (!response.ok) throw response.error
        return response.value
      },
      open: id => scope.uiWorkspace.openSession(id),
    }
    installMissionCard(scope, missions, t)
    scope.effect(() => {
      panelApis.update(panels => { panels.missions = missions })
      return () => panelApis.update(panels => { delete panels.missions })
    }, 'aevora-control: workspace goals')
  })
  ctx.inject(['remote.aevoraControl', 'sessions'], scope => {
    const usage = createUsageApi(scope)
    scope.effect(() => {
      panelApis.update(panels => { panels.usage = usage })
      return () => panelApis.update(panels => { delete panels.usage })
    }, 'aevora-control: usage report')
  })
  ctx.inject(['remote.aevoraControl', 'sessions', 'uiWorkspace'], scope => {
    const growth: GrowthApi = {
      read: async () => {
        const result = await scope.remote.aevoraControl.readGrowth()
        if (!result.ok) throw result.error
        return result.value
      },
      change: async (change, signal) => {
        const result = await scope.remote.aevoraControl.changeGrowth(change, signal)
        if (!result.ok) throw result.error
        return result.value
      },
      title: id => scope.sessions.list.getSnapshot().byId[id]?.displayTitle,
      open: id => scope.uiWorkspace.openSession(id),
    }
    scope.effect(() => {
      panelApis.update(panels => { panels.growth = growth })
      return () => panelApis.update(panels => { delete panels.growth })
    }, 'aevora-control: growth records')
  })
  ctx.inject(['remote.aevoraControl', 'uiSession', 'uiWorkspace', 'layout'], scope => {
    const status = scope.uiSession.sessionStatus
    const activity: CompanionActivityApi = {
      follow: signal => scope.remote.aevoraControl.followActivity(signal),
      subscribe: status.subscribe,
      pending: id => status.getSnapshot().get(id)?.pendingInteraction,
      open: async (id, key, signal) => {
        const opening = scope.layout.beginNavigation()
        const result = await scope.remote.aevoraControl.canOpenActivityChat(id)
        if (!result.ok || !result.value || signal.aborted || opening.aborted
          || (key !== undefined && activity.pending(id)?.key !== key)) return false
        scope.uiWorkspace.openSession(id)
        return true
      },
    }
    scope.effect(() => {
      panelApis.update(panels => { panels.activity = activity })
      return () => panelApis.update(panels => { delete panels.activity })
    }, 'aevora-control: companion activity')
  })
  ctx.inject(['remote.aevoraQqSocial'], scope => {
    const remote = scope.remote.aevoraQqSocial
    const qqSocial: QqSocialApi = {
      read: async () => {
        const res = await remote.read()
        if (!res.ok) throw res.error
        return res.value
      },
      connect: async (partner, rev, app, enabled, secret) => {
        const res = enabled && secret ? await remote.connection(partner, rev, app, enabled, secret)
          : await remote.connection(partner, rev, app, enabled)
        if (!res.ok) throw res.error
        return res.value
      },
      configure: async request => {
        const res = await remote.configure(request)
        if (!res.ok) throw res.error
        return res.value
      },
      browse: async target => {
        const res = await remote.browse(target)
        if (!res.ok) throw res.error
        return res.value
      },
      askRecords: async (...args) => {
        const res = await remote.askRecords(...args)
        if (!res.ok) throw res.error
        return res.value
      },
      replyFromDesktop: async (...args) => {
        const res = await remote.replyFromDesktop(...args)
        if (!res.ok) throw res.error
        return res.value
      },
      ownerImageChoices: async (...args) => {
        const res = await remote.ownerImageChoices(...args)
        if (!res.ok) throw res.error
        return res.value
      },
      sendOwnerImage: async (...args) => {
        const res = await remote.sendOwnerImage(...args)
        if (!res.ok) throw res.error
        return res.value
      },
      previewOwnerImage: async (sessionId, attachment, signal) => {
        const conversation = scope.get('uiConversation'), sessions = scope.get('sessions')
        if (!conversation || !sessions) throw Error('QQ_OWNER_IMAGE_UNAVAILABLE')
        const reference = sessions.retain(sessionId, { source: 'aevoraOwnerQqImage', signal })
        const release = () => reference.release()
        signal.addEventListener('abort', release, { once: true })
        try {
          await reference.ready
          return await conversation.imageUrl(sessionId, attachment)
        } catch (error) {
          signal.removeEventListener('abort', release)
          release()
          throw error
        }
      },
      ownerTargets: async () => {
        const res = await remote.ownerTargets()
        if (!res.ok) throw res.error
        return res.value
      },
      bindOwner: async (...args) => {
        const res = await remote.bindOwner(...args)
        if (!res.ok) throw res.error
        return res.value
      },
      pair: async (partner, rev, kind) => {
        const res = await remote.pair(partner, rev, kind)
        if (!res.ok) throw res.error
        return res.value
      },
    }
    scope.effect(() => {
      panelApis.update(panels => { panels.qqSocial = qqSocial })
      return () => panelApis.update(panels => { delete panels.qqSocial })
    }, 'aevora-control: QQ settings')
  })
  ctx.inject(['remote.aevoraReadingActivities'], scope => {
    const remote = scope.remote.aevoraReadingActivities
    const readingActivity: ReadingActivityApi = {
      read: async research => {
        const res = research ? await remote.readResearch() : await remote.read()
        if (!res.ok) throw res.error
        return res.value
      },
      change: async request => {
        const res = await remote.change(request)
        if (!res.ok) throw res.error
        return res.value
      },
    }
    scope.effect(() => {
      panelApis.update(panels => { panels.readingActivity = readingActivity })
      return () => panelApis.update(panels => { delete panels.readingActivity })
    }, 'aevora-control: reading settings')
  })
  ctx.inject(['remote.aevoraReadingActivities', 'sessions', 'uiWorkspace', 'layout'], scope => {
    const navigation = discoveryNavigation(scope, discoveryFocus)
    scope.effect(() => {
      discovery = navigation
      panelApis.update(panels => { panels.readingInbox = navigation.api })
      return () => {
        discovery = undefined
        panelApis.update(panels => { delete panels.readingInbox })
      }
    }, 'aevora-control: companion inbox')
  })
  ctx.inject(['uiConversation'], scope => installCompanionDiaryRow(scope, t))
  ctx.inject(['uiConversation'], scope => installDouyinShareCorrectionRow(scope, t))
  const externalObservation = desktopObservationApi()
  const desktop = typeof window === 'undefined' ? undefined
    : (window as Window & { dshDesktop?: { openDesktopPet?: () => Promise<boolean>; desktopPet?: DesktopPetBridge } }).dshDesktop
  const openDesktopPet = desktop?.openDesktopPet
  ctx.inject(['remote.aevoraControl', 'remote.commands', 'slots', 'uiWorkspace', 'layout'], scope => {
    installDiaryLibrary(scope, t, () => ({
      panelApis, observationEnabled, openDesktopPet, observation: externalObservation,
      openQqSession: id => scope.uiWorkspace.openSession(SessionId(id)),
      petLabels: { show: t('aevora.companion.show'), unavailable: t('aevora.companion.unavailable') },
      petSettings: scope.get('configForms')?.get<DesktopPetSettings>('aevora-control'),
    }))
  })
  const petBridge = desktop?.desktopPet
  const textCompanion = externalObservation?.textCompanion
  const companionView = createSnapshotStore<TextCompanionView | undefined>(undefined)
  const closeCompanionView = (viewId: string): void => {
    if (companionView.getSnapshot()?.id === viewId) companionView.set(undefined)
  }
  if (petBridge !== undefined && externalObservation !== undefined && textCompanion !== undefined) {
    ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
      name: 'conversation.input.overlay', id: 'aevora-text-companion', locale: NS,
      inject: sessionId => ({
        sessionId, api: textCompanion, list: () => externalObservation.list(), companionView, close: closeCompanionView,
      }),
    }, TextCompanionDialog))
  }
  if (petBridge !== undefined) {
    ctx.inject(['configForms', 'sessions', 'workspaces', 'uiConversation', 'uiWorkspace'], (scope: ClientContext) => {
      installDesktopPet(scope, petBridge, () => t('petCompletionSpeech'), revealCompanion, controls => {
        panelApis.update(panels => { panels.petControls = controls })
        return () => panelApis.update(panels => { delete panels.petControls })
      }, textCompanion === undefined ? undefined : {
        open: (sessionId, viewId) => { companionView.set({ id: viewId, sessionId }) },
        close: (sessionId) => {
          if (companionView.getSnapshot()?.sessionId === sessionId) companionView.set(undefined)
        },
      }, externalObservation?.edgeReview)
    })
  }
  ctx.effect(() => () => { void externalObservation?.stop().catch(() => undefined) }, 'aevora-control: stop external observation')
  if (externalObservation?.retainKeyFrame !== undefined) {
    ctx.inject(['commandUi', 'sessions'], (scope: ClientContext) => {
      const dialogSession = createSnapshotStore<SessionId | undefined>(undefined)
      const close = (sessionId: SessionId): void => {
        if (dialogSession.getSnapshot() === sessionId) dialogSession.set(undefined)
      }
      scope.slots.inject('conversation.input.overlay', () => scope.slots.register({
        name: 'conversation.input.overlay', id: 'aevora-key-frame', locale: NS,
        inject: sessionId => ({ api: externalObservation, sessionId, dialogSession, close,
          readReviewNote: (id: string) => scope.get('aevoraPetObservationVoice')?.reviewNote(sessionId, id),
        }),
      }, KeyFrameDialog))
      scope.effect(() => scope.commandUi.register({
        name: 'aevora-window-key-frame',
        label: () => t('keyFrameSessionTitle'),
        launcherSection: () => t('tab'),
        available: ({ sessionId }) => {
          const session = scope.sessions.binding(sessionId)?.session.getSnapshot()
          return session?.subagent === null && !session.removed
        },
        ui: { kind: 'action', run: ({ sessionId }) => { dialogSession.set(sessionId) } },
      }), 'aevora-control: Session capture launcher')
    })
  }
  ctx.remoteAccess.whenAccess('pluginManager/listBundles', function* () {
    const stop = observeWindowPlugin(ctx, observationEnabled)
    const controls = ctx.inject(['configForms'], scope => {
      scope.slots.inject('plugins.tab', () => scope.slots.register({
        name: 'plugins.tab', id: 'aevora', order: 5, label: () => t('tab'), locale: NS,
        inject: () => ({ form: scope.configForms.get<DesktopPetSettings>('aevora-control') }),
      }, AevoraPluginsTab))
    })
    yield () => controls.dispose()
    yield () => { stop() }
  })
}
