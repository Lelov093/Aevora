/** Motion for visible map and request objects. */
import * as THREE from 'three'
import type { SceneResources } from './scene-resources.ts'
import type { buildStaticMap, buildSourceMap } from './static-map.ts'
import type { buildRequestOverlay } from './request-overlay.ts'
import { flowPosition } from './scene-primitives.ts'
interface Frame { time:number; progress:number; motionFactor:number; selectedId:string|undefined; hoveredId:string|undefined; yaw:number }
/** Advance the visible objects one frame without changing their evidence or ownership. */
export function advanceSceneMotion(res:SceneResources, map:ReturnType<typeof buildStaticMap>, sources:ReturnType<typeof buildSourceMap>,
  overlay:ReturnType<typeof buildRequestOverlay>, {time,progress,motionFactor,selectedId,hoveredId,yaw}:Frame) {
  const { regionFields, neighborhoodCores, regionCores, coreGlow, coreHalo, coreSphere, coreShell, coreRings, coreHelices } = map
  const { neuronNodes, instancedSources } = sources
  const { activationMeshes, fragmentMeshes, coreFragmentMeshes } = overlay
  const { sourceObjects, coreGroup, stepGroup } = res
  for (const object of stepGroup.children) {
    const path = object.userData.path
    if (path instanceof THREE.CurvePath) object.position.copy(path.getPoint(progress))
  }
  regionFields.forEach((field, index) => {
    field.rotation.z += 0.00008 * (index + 1) * motionFactor
    field.rotation.y += 0.00005 * (index + 1) * motionFactor
  })
  neighborhoodCores.forEach((node, index) => {
    const neighborhood = node.userData.neighborhood
    if (!neighborhood) return
    const emphasis = node.userData.selected ? 1.28 : node.userData.hovered ? 1.18 : 1
    const pulse = 1 + Math.sin(time * 0.0018 + index * 0.7) * (node.userData.selected ? 0.08 : node.userData.hovered ? 0.06 : 0.03) * motionFactor
    node.scale.setScalar(emphasis * pulse)
    neighborhood.lens.rotation.z += 0.0012 * (index % 2 === 0 ? 1 : -1) * motionFactor
    neighborhood.core.rotation.y += 0.001 * motionFactor
    if (neighborhood.halo.material) neighborhood.halo.material.opacity = neighborhood.halo.material.userData.baseOpacity * (node.userData.selected ? 2.4 : node.userData.hovered ? 1.9 : 1)
  })
  regionCores.forEach((node, index) => {
    const region = node.userData.region
    if (!region) return
    const emphasis = node.userData.selected ? 1.22 : node.userData.hovered ? 1.14 : 1
    const pulse = 1 + Math.sin(time * 0.0016 + index * 0.8) * (node.userData.selected ? 0.07 : node.userData.hovered ? 0.05 : 0.025) * motionFactor
    node.scale.setScalar(emphasis * pulse)
    region.ring.rotation.z += 0.0006 * (index + 1) * motionFactor
    region.core.rotation.y += 0.0004 * motionFactor
    if (region.halo.material) region.halo.material.opacity = region.halo.material.userData.baseOpacity * (node.userData.selected ? 2.2 : node.userData.hovered ? 1.8 : 1)
  })
  neuronNodes.forEach((node, index) => {
    const neuron = node.userData.neuron
    const emphasis = node.userData.selected ? 1.38 : node.userData.hovered ? 1.22 : 1
    const pulse = 1 + Math.sin(time * 0.0022 + neuron.phase) * (node.userData.selected ? 0.08 : node.userData.hovered ? 0.06 : 0.035) * motionFactor
    node.scale.setScalar(emphasis * pulse)
    neuron.shell.rotation.y += 0.0014 * (index % 2 === 0 ? 1 : -1) * motionFactor
    neuron.shell.rotation.z += 0.0008 * motionFactor
    neuron.orbitRings.forEach((ring: THREE.Mesh, ringIndex: number) => {
      ring.rotation.z += 0.0012 * (ringIndex + 1) * (index % 2 === 0 ? 1 : -1) * motionFactor
    })
    if (neuron.halo.material) neuron.halo.material.opacity = neuron.halo.material.userData.baseOpacity * (node.userData.selected ? 1.5 : node.userData.hovered ? 1.3 : 1)
  })
  if (instancedSources) {
    const instances = instancedSources
    instances.ids.forEach((id, index) => {
      const node = sourceObjects.get(id)
      if (!node) return
      const emphasis = node.userData.selected ? 1.38 : node.userData.hovered ? 1.22 : 1
      const pulse = 1 + Math.sin(time * 0.0022 + (instances.phases[index] ?? 0)) * (node.userData.selected ? 0.08 : node.userData.hovered ? 0.06 : 0.035) * motionFactor
      instances.dummy.position.copy(node.position)
      instances.dummy.scale.setScalar((instances.baseScales[index] ?? 1) * emphasis * pulse)
      instances.dummy.updateMatrix()
      instances.mesh.setMatrixAt(index, instances.dummy.matrix)
    })
    instancedSources.mesh.instanceMatrix.needsUpdate = true
  }
  let mergedCount = 0
  const animateFlowNode = (node: THREE.Group, index: number, size: number) => {
    if (!node.visible || node.parent?.visible === false) return
    const flow: { curve: THREE.CatmullRomCurve3; phase: number } | undefined = node.userData.flow
    let travelScale = 1
    if (flow) {
      const nextProgress = Math.min(1, progress + 0.025)
      const position = flowPosition(flow, progress)
      node.position.copy(position)
      node.lookAt(flowPosition(flow, nextProgress))
      if (progress > 0.92) {
        mergedCount += 1
        travelScale = 0.28
      }
    } else if (node.userData.basePosition) {
      node.position.copy(node.userData.basePosition)
    }
    const emphasis = node.userData.selected ? 1.55 : node.userData.hovered ? 1.36 : 1
    const idlePhase = Number.isFinite(node.userData.idlePhase) ? node.userData.idlePhase : index * 0.6
    const pulse = 1 + Math.sin(time * 0.0018 + idlePhase) * (node.userData.selected ? 0.1 : node.userData.hovered ? 0.08 : 0.04) * motionFactor
    node.scale.setScalar(size * emphasis * travelScale * pulse)
    const proxy: THREE.Mesh | undefined = node.userData.pickProxy
    if (proxy) {
      proxy.position.copy(node.position)
      proxy.scale.setScalar(proxy.userData.radius * node.scale.x)
    }
    node.rotation.z += 0.0006 * motionFactor
  }
  activationMeshes.forEach((mesh, index) => animateFlowNode(mesh, index, 0.7))
  fragmentMeshes.forEach((mesh, index) => animateFlowNode(mesh, index + activationMeshes.length, 0.58))
  coreFragmentMeshes.forEach((mesh, index) => {
    if (!mesh.visible) return
    const selected = selectedId === mesh.userData.objectId
    const hovered = hoveredId === mesh.userData.objectId
    const emphasis = selected ? 1.24 : hovered ? 1.16 : 1
    const pulse = 1 + Math.sin(time * 0.0017 + index * 0.6) * (selected ? 0.1 : hovered ? 0.08 : 0.06) * motionFactor
    mesh.scale.setScalar(emphasis * pulse)
    mesh.rotation.y += 0.0007 * motionFactor
    mesh.rotation.x += 0.0003 * motionFactor
  })
  const coreEmphasis = coreGroup.userData.selected ? 1.24 : coreGroup.userData.hovered ? 1.16 : 1
  const corePulse = 1 + Math.sin(time * 0.0018) * (coreGroup.userData.selected ? 0.1 : coreGroup.userData.hovered ? 0.08 : 0.06) * motionFactor + Math.min(mergedCount, 6) * 0.012
  const pulse = corePulse * coreEmphasis
  coreGlow.scale.setScalar(pulse)
  coreHalo.scale.setScalar(0.94 + pulse * 0.08)
  coreSphere.scale.setScalar(1 + Math.sin(time * 0.0018 + 0.7) * 0.06 * motionFactor)
  if (coreGlow.material) coreGlow.material.opacity = coreGlow.material.userData.baseOpacity * (coreGroup.userData.selected ? 1.7 : coreGroup.userData.hovered ? 1.45 : 1)
  if (coreHalo.material) coreHalo.material.opacity = coreHalo.material.userData.baseOpacity * (coreGroup.userData.selected ? 1.8 : coreGroup.userData.hovered ? 1.5 : 1)
  coreShell.rotation.y += 0.0008 * motionFactor
  coreShell.rotation.x += 0.00045 * motionFactor
  coreHelices.forEach((helix, index) => {
    helix.rotation.y += 0.0009 * (index % 2 === 0 ? 1 : -1) * motionFactor
    helix.rotation.x += 0.00035 * motionFactor
  })
  coreRings.forEach((ring, index) => {
    ring.rotation.z += 0.00035 * (index + 1) * motionFactor
    ring.rotation.y = yaw * 0.3 + index * 0.12
  })
}
