/** QQ Session labels and the controls used by external connections. */
import type { QqSessionChoice } from '../qq-social-types.ts'
export { Button, Choice, Input } from './AevoraControls.tsx'

/** Give untitled or identically named Sessions distinct human-readable labels. */
export function sessionChoices(sessions: QqSessionChoice[], untitled: string) {
  const counts = new Map<string, number>()
  const names = sessions.map(s => s.title && s.title !== s.id ? s.title : untitled)
  return sessions.map((s, i) => {
    const name = names[i]!, n = (counts.get(name) ?? 0) + 1
    counts.set(name, n)
    return { id: s.id, label: names.indexOf(name) === names.lastIndexOf(name) ? name : name + ' · ' + n }
  })
}
