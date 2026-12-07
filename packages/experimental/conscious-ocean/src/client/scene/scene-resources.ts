/** Per-viewport label indices, picking and GPU ownership. */
import * as THREE from 'three'
import type { DisplayName } from '../display-labels.ts'
import { createGlowTexture, createLabel } from './scene-primitives.ts'

export interface WorldLabel {
  element: HTMLButtonElement
  object: THREE.Object3D
  overview: boolean
  width: number
}

/** @param labelLayer - Accessible viewport labels. @returns Scoped groups, hit targets and shared GPU resources. */
export function createSceneResources(labelLayer: HTMLElement) {
  const world = new THREE.Group()
  const regionGroup = new THREE.Group()
  const neighborhoodGroup = new THREE.Group()
  const relationGroup = new THREE.Group()
  const activationGroup = new THREE.Group()
  const sourceGroup = new THREE.Group()
  const fragmentGroup = new THREE.Group()
  const coreGroup = new THREE.Group()
  const stepGroup = new THREE.Group()
  const pickGroup = new THREE.Group()
  const backgroundGroup = new THREE.Group()
  pickGroup.visible = false
  world.add(backgroundGroup, regionGroup, neighborhoodGroup, relationGroup, activationGroup, sourceGroup, fragmentGroup, coreGroup, stepGroup, pickGroup)
  const sourceRoutes = new THREE.Group()
  const coreFragmentLayer = new THREE.Group()
  world.add(sourceRoutes, coreFragmentLayer)

  const sourceObjects = new Map<string, THREE.Object3D>()
  const objectPositions = new Map<string, THREE.Vector3>()
  const labelObjects = new Map<string, WorldLabel>()
  const labelMetrics = document.createElement('canvas').getContext('2d')
  const labelFont = getComputedStyle(labelLayer).fontFamily || 'sans-serif'
  const focusTargets = new Map<string, THREE.Vector3>()
  const corePosition = new THREE.Vector3()
  const projectionGeometry = new THREE.TetrahedronGeometry(0.06, 0)
  const fragmentGeometry = new THREE.OctahedronGeometry(0.07, 0)
  const glowTexture = createGlowTexture()
  const sharedGeometries = new Set<THREE.BufferGeometry>([projectionGeometry, fragmentGeometry])
  const pickGeometry = new THREE.SphereGeometry(1, 12, 8)
  const pickMaterial = new THREE.MeshBasicMaterial({ visible: false })
  sharedGeometries.add(pickGeometry)
  const sharedMaterials = new Set<THREE.Material>([pickMaterial])

  function disposeGroup(group: THREE.Group) {
    group.children.forEach((child) => {
      child.traverse((object) => {
        if (object instanceof THREE.InstancedMesh) object.dispose()
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points || object instanceof THREE.Sprite)) return
        if (!(object instanceof THREE.Sprite) && !sharedGeometries.has(object.geometry)) object.geometry.dispose()
        const materials: THREE.Material[] = Array.isArray(object.material) ? object.material : [object.material]
        materials.forEach((material) => {
          if (!sharedMaterials.has(material)) material.dispose()
        })
      })
    })
    group.clear()
  }

  function layerIndex() {
    const picks = new THREE.Group()
    pickGroup.add(picks)
    const ids = new Set<string>()
    const addPickProxy = (objectId: string, position: THREE.Vector3, radius: number) => {
      const proxy = new THREE.Mesh(pickGeometry, pickMaterial)
      proxy.position.copy(position)
      proxy.scale.setScalar(radius)
      proxy.userData.objectId = objectId
      proxy.userData.pickable = true
      proxy.userData.pickEnabled = true
      proxy.userData.radius = radius
      picks.add(proxy)
      return proxy
    }
    const addLabel = (item: DisplayName, object: THREE.Object3D, className: string, overview = false) => {
      ids.add(item.id)
      const element = createLabel(item, className)
      if (labelMetrics) labelMetrics.font = `${overview ? 11 : 10}px ${labelFont}`
      const textWidth = labelMetrics?.measureText(item.label).width ?? item.label.length * 11
      labelLayer.appendChild(element)
      labelObjects.set(item.id, { element, object, overview, width: Math.max(34, Math.min(240, textWidth + 16)) })
    }

    function clear() {
      disposeGroup(picks)
      for (const id of ids) {
        labelObjects.get(id)?.element.remove()
        labelObjects.delete(id)
        sourceObjects.delete(id)
        objectPositions.delete(id)
        focusTargets.delete(id)
      }
      ids.clear()
    }
    return { picks, addLabel, addPickProxy, clear }
  }
  const mapIndex = layerIndex(), sourceIndex = layerIndex(), overlayIndex = layerIndex()
  function clearOverlay() {
    for (const entry of labelObjects.values()) delete entry.element.dataset.cursorStep
    overlayIndex.clear()
    for (const group of [relationGroup, activationGroup, fragmentGroup, coreFragmentLayer, stepGroup]) disposeGroup(group)
  }
  function clearSources() {
    sourceIndex.clear()
    disposeGroup(sourceGroup)
    disposeGroup(sourceRoutes)
  }
  function clearMap() {
    mapIndex.clear()
    for (const group of [regionGroup, neighborhoodGroup, coreGroup, backgroundGroup]) disposeGroup(group)
  }
  function dispose() {
    clearOverlay()
    clearSources()
    clearMap()
    projectionGeometry.dispose()
    fragmentGeometry.dispose()
    pickGeometry.dispose()
    pickMaterial.dispose()
    glowTexture?.dispose()
  }
  return { world, regionGroup, neighborhoodGroup, sourceGroup, sourceRoutes, relationGroup, activationGroup, fragmentGroup,
    stepGroup, coreGroup, coreFragmentLayer, pickGroup, backgroundGroup, sourceObjects, objectPositions, focusTargets, labelObjects,
    glowTexture, projectionGeometry, fragmentGeometry, pickGeometry, pickMaterial, corePosition, mapIndex, sourceIndex, overlayIndex,
    clearOverlay, clearSources, clearMap, dispose }
}
export type SceneResources = ReturnType<typeof createSceneResources>
