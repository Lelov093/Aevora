/** Aevora's switch cards are also available when its companion service is turned off. */
import type { ReactNode } from 'react'
import { StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'

/** One independently switchable capability in the Aevora tab. */
export function AevoraSwitchCard({ title, description, status, dot, children }: {
  title: string
  description?: string | undefined
  status: string
  dot: StateDotState
  children: ReactNode
}) {
  return <article aria-label={title} data-aevora-switch-card>
    <div>
      <h3><StateDot state={dot} />{title}</h3>
      {description && <p>{description}</p>}
      <small>{status}</small>
    </div>
    {children}
  </article>
}
