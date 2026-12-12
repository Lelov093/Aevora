/** Concrete palettes shared by the Host's first paint and the live client registry. */
import { AEVORA_TOKENS } from './aevora.ts'
import { AZURE_BLOOM_TOKENS } from './azure-bloom.ts'
import { CLOUD_WHALE_TOKENS } from './cloud-whale.ts'
import { DUSK_RAIN_TOKENS } from './dusk-rain.ts'
import type { ThemePreference } from './theme-settings.ts'

type Palette = {
  colorScheme: 'light' | 'dark'
  background: string
  tokens: Readonly<Record<string, string>>
}

/** Each selectable fixed preference supplies its own canvas and variable overrides. */
export const BUILTIN_PALETTES = {
  light: { colorScheme: 'light', background: '#fff', tokens: Object.freeze({}) },
  dark: { colorScheme: 'dark', background: '#151517', tokens: Object.freeze({}) },
  'azure-bloom': { colorScheme: 'light', background: '#f6fbff', tokens: AZURE_BLOOM_TOKENS },
  aevora: { colorScheme: 'light', background: AEVORA_TOKENS['--aevora-surface-reading']!, tokens: AEVORA_TOKENS },
  'aevora-rain': { colorScheme: 'light', background: DUSK_RAIN_TOKENS['--aevora-surface-reading'], tokens: DUSK_RAIN_TOKENS },
  'aevora-whale': { colorScheme: 'light', background: CLOUD_WHALE_TOKENS['--aevora-surface-reading'], tokens: CLOUD_WHALE_TOKENS },
} as const satisfies Record<Exclude<ThemePreference, 'system'>, Palette>
