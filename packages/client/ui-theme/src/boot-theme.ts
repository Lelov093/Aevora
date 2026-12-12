/**
 * Theme bootstrap row for the browser's pre-plugin interval. Each index
 * render embeds the current durable built-in preference, font sizes, and
 * font-family lists. Head CSS colors the document canvas before script
 * execution; the body script installs the palette selector and font variables
 * that the client presenters adopt.
 */

import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'
import { BUILTIN_PALETTES } from './builtin-themes.ts'
import {
  DEFAULT_FONT_SIZES, DEFAULT_PREFERENCE, FONT_ROLES, FONT_SIZE_SPECS, fontFamilyVariable, normalizeFontFamily,
  type FontFamilies, type FontSizes, type ThemePreference,
} from './theme-settings.ts'

function paletteStyle(id: keyof typeof BUILTIN_PALETTES): string {
  const { colorScheme, background, tokens } = BUILTIN_PALETTES[id]
  const canvas = `:root{color-scheme:${colorScheme}}body{background-color:${background};--dsh-boot-bg:${background}}`
  const serialized = Object.entries(tokens).map(([name, value]) => `${name}:${value}`).join(';')
  return serialized === '' ? canvas : `${canvas}body[data-ds-theme="${id}"]{${serialized}}`
}

function bootThemeStyle(preference: ThemePreference): string {
  return preference === 'system'
    ? `${paletteStyle('light')}@media(prefers-color-scheme:dark){${paletteStyle('dark')}}`
    : paletteStyle(preference)
}

/** Build the body script that installs the palette selector and font variables. */
function bootThemeBodyScript(preference: ThemePreference, fontSizes: FontSizes, fontFamilies: FontFamilies): string {
  const source = preference === 'system' ? preference : BUILTIN_PALETTES[preference].colorScheme
  const sizes = FONT_ROLES.map(role =>
    `\n  document.body.style.setProperty(${JSON.stringify(FONT_SIZE_SPECS[role].variable)}, ${JSON.stringify(`${fontSizes[role]}px`)})`).join('')
  const families = FONT_ROLES.flatMap((kind) => {
    const list = normalizeFontFamily(fontFamilies[kind])
    return list === '' ? [] : [`\n  document.body.style.setProperty(${JSON.stringify(fontFamilyVariable(kind))}, ${JSON.stringify(list)})`]
  }).join('')
  return `(() => {
  const preference = ${JSON.stringify(preference)}
  const source = ${JSON.stringify(source)}
  const dark = source === 'dark' || (source === 'system'
    && typeof matchMedia !== 'undefined'
    && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.dsThemeSource = source
  document.body.dataset.dsTheme = source === 'system' ? (dark ? 'dark' : 'light') : preference
  document.body.toggleAttribute('data-ds-dark-theme', dark)${sizes}${families}
})()`
}

/**
 * Theme bootstrap rows: head CSS colors the document canvas before
 * first paint, then the body script installs the palette selector and font
 * size and font families before the shell mount and module script.
 * @param preference - Current Host-backed built-in preference.
 * @param fontSizes - Current Host-backed font sizes in px by role.
 * @param fontFamilies - Current Host-backed font lists; each is normalized before embedding.
 * @returns head and body script rows in execution order.
 */
export function bootThemeInjections(
  preference: ThemePreference = DEFAULT_PREFERENCE,
  fontSizes: FontSizes = DEFAULT_FONT_SIZES,
  fontFamilies: FontFamilies = { text: '', code: '', terminal: '' },
): IndexInjection[] {
  return [
    { kind: 'style', text: bootThemeStyle(preference) },
    { kind: 'script', placement: 'body', text: bootThemeBodyScript(preference, fontSizes, fontFamilies) },
  ]
}
