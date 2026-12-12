/** Inline choice for companion settings. */
import type { ComponentProps } from 'react'
import { Choice } from './AevoraControls.tsx'

/** @param props - Setting label, current value and available choices. @returns The compact settings menu. */
export function SettingsChoice(props: ComponentProps<typeof Choice>) {
  return <Choice {...props} inline />
}
