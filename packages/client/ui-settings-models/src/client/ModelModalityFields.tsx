/** Capability switches in the model settings form. */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ModelsKey } from './locales.ts'
import { modalityDirections, modalityLabel } from './model-modalities.ts'
import type { ModalityDirection, ModelModalities } from './model-modalities.ts'
import styles from './ModelsSection.module.css'

type Copy = (key: ModelsKey) => string

/** One visible capability and its current selection. */
export interface ModalityChoice {
  name: string
  checked: boolean
  mixed?: boolean
}

interface ModalityFieldsetProps {
  direction: ModalityDirection
  position?: number
  choices: readonly ModalityChoice[]
  disabled: boolean
  t: Copy
  onToggle: (name: string, checked: boolean) => void
}

/** Render one input or output group for a model or a selection of models.
 * @param props - group, capability choices, and their change handler.
 * @returns the labeled switches for this direction.
 */
export function ModelModalityFieldset({ direction, position, choices, disabled, t, onToggle }: ModalityFieldsetProps): ReactNode {
  const title = t(direction === 'input' ? 'modelInputTypes' : 'modelOutputTypes')
  return (
    <fieldset className={styles['modelInputTypes']} aria-label={position === undefined ? title : `${title} ${String(position)}`}>
      <legend className={styles['modelFieldLabel']}>{title}</legend>
      <div className={styles['modelMediaChoices']}>
        {choices.map(({ name, checked, mixed }) => {
          const label = modalityLabel(name, t)
          const runnable = name === 'text' || (direction === 'input' && name === 'image')
          return (
            <span className={styles['modelMediaChoice']} key={name}>
              <span>{label}</span>
              <Switch label={label} checked={checked} disabled={disabled || (name === 'text' && checked)}
                onChange={next => { onToggle(name, next) }} />
              {mixed === true && <small>{t('modelMediaMixed')}</small>}
              {!runnable && <small>{t('modelMediaUnavailable')}</small>}
            </span>
          )
        })}
      </div>
    </fieldset>
  )
}

const manualTypes = {
  input: ['image', 'audio', 'video', 'file'],
  output: ['image', 'audio', 'video', '3d', 'embedding'],
} as const

/** Props of {@link ModelModalityFields}. */
export interface ModelModalityFieldsProps {
  media: ModelModalities
  position: number
  pending: boolean
  disabled: boolean
  t: Copy
  onToggle: (direction: ModalityDirection, name: string, enabled: boolean) => void
  onConfirm: (direction: ModalityDirection, name: string, supported: boolean) => void
}

/** Show discovered choices and a confirmation control for undisclosed directions.
 * @param props - resolved choices, lookup state, and draft edits.
 * @returns the model's capability settings.
 */
export function ModelModalityFields({ media, position, pending, disabled, t, onToggle, onConfirm }: ModelModalityFieldsProps): ReactNode {
  const [confirming, setConfirming] = useState(false)
  const undisclosed = modalityDirections.filter(direction => !media.disclosed[direction])
  return (
    <div className={styles['modelMedia']}>
      {modalityDirections.map(direction => (
        <ModelModalityFieldset key={direction} direction={direction} position={position} choices={media.supported[direction].map(name => ({
          name, checked: media.enabled[direction].includes(name),
        }))} disabled={disabled} t={t} onToggle={(name, next) => { onToggle(direction, name, next) }} />
      ))}
      {pending ? <p className={styles['advancedHint']} role="status">{t('modelMediaDetecting')}</p> : (
        undisclosed.length > 0 && (
          <div className={styles['modelMediaConfirmation']}>
            {undisclosed.some(direction => media.unknown[direction]) && (
              <p className={styles['advancedHint']}>{t('modelMediaUnknown')}</p>
            )}
            <button type="button" className={styles['linkButton']} aria-expanded={confirming} disabled={disabled}
              onClick={() => { setConfirming(!confirming) }}>{t('modelMediaConfirm')}</button>
            {confirming && undisclosed.map(direction => (
              <fieldset className={styles['modelInputTypes']} key={direction}>
                <legend className={styles['modelFieldLabel']}>{t(direction === 'input' ? 'modelInputTypes' : 'modelOutputTypes')}</legend>
                <div className={styles['modelMediaChoices']}>
                  {manualTypes[direction].map(name => {
                    const label = modalityLabel(name, t)
                    return (
                      <span className={styles['modelMediaChoice']} key={name}>
                        <span>{label}</span>
                        <Switch label={`${t('modelMediaConfirm')} · ${t(direction === 'input' ? 'modelInputTypes' : 'modelOutputTypes')} · ${label}`}
                          checked={media.supported[direction].includes(name)} disabled={disabled}
                          onChange={next => { onConfirm(direction, name, next) }} />
                      </span>
                    )
                  })}
                </div>
              </fieldset>
            ))}
          </div>
        )
      )}
    </div>
  )
}
