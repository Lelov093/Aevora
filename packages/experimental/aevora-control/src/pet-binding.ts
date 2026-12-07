/** Desktop pet bindings shared by the Profile and the primary Client. */
import { z } from 'zod'

/** The workspace and session saved by the pet's binding control. */
export const petBindingSchema = z.object({ workspaceId: z.string().max(256), sessionId: z.string().max(256) })

/** An empty coordinate is an unselected value in the Profile. */
export type PetBinding = Readonly<z.infer<typeof petBindingSchema>>

/**
 * @param left - First saved or resolved binding.
 * @param right - Second saved or resolved binding.
 * @returns Whether both address the same workspace and Session.
 */
export function samePetBinding(left: PetBinding, right: PetBinding): boolean {
  return left.workspaceId === right.workspaceId && left.sessionId === right.sessionId
}
