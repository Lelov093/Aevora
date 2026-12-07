/** Labels shared by the map list and the object inspector. */
import type { ActivationTraceStatus, ProvenanceStatus } from '../types.ts'
import type { ConsciousOceanKey } from './locales.ts'
import type { DisplaySource } from './display-projection.ts'
import type { OceanDescriptor } from './recursive-view.ts'
import type { OceanSceneMode } from './renderer.ts'

export const activationStatus: Record<ActivationTraceStatus, ConsciousOceanKey> = {
  forming: 'statusForming', prepared: 'statusPrepared', submitted: 'statusSubmitted', completed: 'statusCompleted',
  failed: 'statusFailed', cancelled: 'statusCancelled', rejected_before_dispatch: 'statusRejected', unknown: 'statusUnknown',
}
export const evidenceKeys: Record<ProvenanceStatus, ConsciousOceanKey> = {
  observed: 'observed', derived: 'derived', estimated: 'estimated', simulated: 'simulated', unavailable: 'statusUnavailable',
}

export const sourceStates: Record<DisplaySource['state'], ConsciousOceanKey> = {
  discovered: 'nodeDiscovered', assessed: 'nodeAssessed', denied: 'nodeDenied', active: 'nodeActive', selected: 'nodeSelected', omitted: 'nodeOmitted', idle: 'nodeIdle',
}


export function canEnter(record: OceanDescriptor | undefined): record is Exclude<OceanDescriptor, {kind:'aggregation-core'|'packet'}> {
  return record !== undefined && record.kind !== 'packet' && record.kind !== 'aggregation-core'
}

/** @param mode - Canvas scene. @param local - Whether the canvas shows a local layer. @returns Whether 3D shows activation projections. */
export function showsProjections(mode: OceanSceneMode, local: boolean) {
  return local || mode === 'trace' || mode === 'replay'
}

/** @param mode - Canvas scene. @param local - Whether the canvas shows a local layer. @returns Whether the canvas shows context fragments. */
export function showsFragments(mode: OceanSceneMode, local: boolean) {
  return local || mode !== 'galaxy'
}

/** @param object - Authorized object. @param mode - Active scene. @param local - Whether the canvas shows a local layer.
 * @param step - Current replay position. @param list - Whether the 2D list supplies the targets.
 * @returns Whether the scene provides a visual target for this object.
 */
export function sceneIncludesObject(object: OceanDescriptor, mode: OceanSceneMode, local: boolean, step: number | undefined, list: boolean) {
  if (object.kind === 'packet') return local || (list && mode !== 'galaxy')
  if (object.kind === 'projection' || object.kind === 'fragment') {
    const layer = object.kind === 'fragment' ? showsFragments(mode, local) : showsProjections(mode, local) || (list && mode !== 'galaxy')
    return layer && (mode !== 'replay' || (object.item.eventSeq !== undefined && object.item.eventSeq <= (step ?? -Infinity)))
  }
  return true
}
