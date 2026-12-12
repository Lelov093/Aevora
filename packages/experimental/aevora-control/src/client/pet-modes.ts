/** Saved notification preferences and explicit, non-starting companion mode changes. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { DesktopPetSettings } from './pet-session.ts'

/** Text progress, optional speech and automatic conversation are independent of live device ownership. */
export interface PetPreferences {
  petText: 'all' | 'results' | 'off'
  petAnnouncements: boolean
  petProactive: boolean
}

/** Presets describe only the settings each action is allowed to change. */
export const petModes = ['quiet', 'focus', 'daily', 'voice', 'explore', 'rest'] as const
/** A previewable mode. */
export type PetMode = typeof petModes[number]

/** Current pet's actual device state, sampled independently of its saved settings. */
export interface PetDevices {
  windowId: number | undefined
  ready: boolean
  active: boolean
  microphone: boolean
  speaker: boolean
  canEnable: boolean
  stopping: boolean
  unconfirmed: boolean
  saving: boolean
}

/** Commands owned by the mounted pet service. A mode can stop devices but never start them. */
export interface PetControls {
  devices: ObservableSnapshot<PetDevices>
  end(windowId: number): void
  device(windowId: number, device: 'microphone' | 'speaker', enabled: boolean): void
  apply(next: Partial<PetPreferences>, revision: number, stop: boolean, windowId: number | undefined): Promise<boolean>
}

/** @param settings - Current Profile including older versions without pet preferences. @returns Effective settings. */
export function petPreferences(settings: DesktopPetSettings): PetPreferences {
  return { petText: settings.petText ?? 'all', petAnnouncements: settings.petAnnouncements ?? true,
    petProactive: settings.petProactive ?? true }
}

/** @param mode - User's choice for preview. @returns Only the requested preference changes and stops. */
export function petPlan(mode: PetMode): { changes: Partial<PetPreferences>; stop: boolean; pause: boolean } {
  switch (mode) {
    case 'quiet': return { changes: { petText: 'all', petAnnouncements: false, petProactive: false }, stop: true, pause: false }
    case 'focus': return { changes: { petText: 'results', petAnnouncements: false, petProactive: false }, stop: true, pause: false }
    case 'daily': return { changes: { petText: 'all', petProactive: true }, stop: false, pause: false }
    case 'voice': return { changes: { petText: 'all', petAnnouncements: true }, stop: false, pause: false }
    case 'explore': return { changes: { petProactive: true }, stop: false, pause: false }
    case 'rest': return { changes: { petText: 'off', petAnnouncements: false, petProactive: false }, stop: true, pause: true }
  }
}

/**
 * @param current - Displayed preferences.
 * @param changes - Only the fields touched by this action.
 * @returns The exact fields to preview and save, excluding unchanged values.
 */
export function petChanges(current: PetPreferences, changes: Partial<PetPreferences>) {
  return (['petText', 'petAnnouncements', 'petProactive'] as const).filter(key =>
    changes[key] !== undefined && current[key] !== changes[key])
}
