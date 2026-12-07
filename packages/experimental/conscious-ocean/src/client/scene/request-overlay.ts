/** Request-specific paths, fragments and cursor markers. */
import * as THREE from 'three'
import type { DisplayProjection } from '../display-projection.ts'
import type { SceneResources } from './scene-resources.ts'
import { COLORS, createGlowSprite, createCoreLattice, createRelationLine, createFlowCurve, createFlowRoute } from './scene-primitives.ts'
import { createStepMarker } from './step-marker.ts'

/** @param res - Viewport resources. @param projection - Visible evidence for this cursor. @param canvas - Canvas receiving the current step identifiers. @returns Movable request objects. */
export function buildRequestOverlay(res: SceneResources, projection: DisplayProjection, canvas: HTMLCanvasElement) {
  const { sourceObjects, objectPositions, focusTargets, corePosition, activationGroup, relationGroup, fragmentGroup, stepGroup,
    coreFragmentLayer, projectionGeometry, fragmentGeometry, glowTexture, labelObjects } = res
  const { addLabel, addPickProxy } = res.overlayIndex
  const activationMeshes: THREE.Group[] = [], fragmentMeshes: THREE.Group[] = [], coreFragmentMeshes: THREE.Group[] = []
  const sourceById = new Map(projection.sources.map(source => [source.id, source]))
  projection.relations.forEach((relation) => {
    const from = objectPositions.get(relation.fromId)
    const to = objectPositions.get(relation.toId)
    if (!from || !to) return
    const checked = relation.state === 'active'
    const current = projection.feedback?.edge?.id === relation.id
    const line = createRelationLine(from, to, current ? COLORS.pearl : checked ? COLORS.mint : COLORS.dim, current ? 1 : checked ? 0.38 : 0.18, false)
    if (current && !from.equals(to)) {
      const middle = from.clone().lerp(to, 0.5)
      middle.y += 0.12
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.09, 8), new THREE.MeshBasicMaterial({ color: COLORS.mint }))
      arrow.position.copy(middle).lerp(to, 0.65)
      arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(middle).normalize())
      stepGroup.add(arrow)
      if (projection.feedback?.label === 'recallVia') {
        const pulse = new THREE.Mesh(new THREE.SphereGeometry(0.045,8,6),new THREE.MeshBasicMaterial({color:COLORS.pearl}))
        pulse.userData.path = new THREE.CurvePath<THREE.Vector3>()
        pulse.userData.path.add(new THREE.LineCurve3(from,middle))
        pulse.userData.path.add(new THREE.LineCurve3(middle,to))
        stepGroup.add(pulse)
      }
    }
    line.userData.relationId = relation.id
    line.userData.evidence = relation.evidence
    line.userData.state = relation.state
    relationGroup.add(line)
  })

  const flowPointsFor = (sourceId: string, target: THREE.Vector3) => {
    const sourceItem = sourceById.get(sourceId)
    const points = [objectPositions.get(sourceId)]
    if (sourceItem?.neighborhoodId) points.push(objectPositions.get(sourceItem.neighborhoodId))
    if (sourceItem?.regionId) points.push(objectPositions.get(sourceItem.regionId))
    points.push(target, corePosition)
    return points.filter(position => position !== undefined)
  }

  projection.activationProjections.forEach((projectionItem) => {
    const source = objectPositions.get(projectionItem.sourceId)
    const target = new THREE.Vector3(projectionItem.position[0], projectionItem.position[1], projectionItem.position[2])
    if (!source) return
    target.copy(source)
    const projectionColor = projectionItem.state === 'denied' || projectionItem.state === 'omitted' ? COLORS.coral : COLORS.cyan
    const node = new THREE.Group()
    node.position.copy(target)
    node.userData.objectId = projectionItem.id
    node.userData.basePosition = target.clone()
    node.userData.idlePhase = projectionItem.id.length * 0.17
    node.userData.eventSeq = projectionItem.eventSeq
    node.userData.pickProxy = addPickProxy(projectionItem.id, target, 0.066)
    const material = new THREE.MeshBasicMaterial({ color: projectionColor, transparent: true, opacity: projectionItem.state === "omitted" ? 0.45 : 0.82, blending: THREE.AdditiveBlending })
    const mesh = new THREE.Mesh(projectionGeometry, material)
    mesh.userData.objectId = projectionItem.id
    node.add(createGlowSprite(glowTexture, projectionColor, projectionItem.state === "omitted" ? 0.12 : 0.18, projectionItem.state === "omitted" ? 0.14 : 0.26), mesh)
    activationGroup.add(node)
    activationMeshes.push(node)
    sourceObjects.set(projectionItem.id, node)
    addLabel(projectionItem, node, 'projection-label')
    objectPositions.set(projectionItem.id, target.clone())
    focusTargets.set(projectionItem.id, target.clone())
  })

  if (projection.recursiveView && Array.isArray(projection.packets)) {
    projection.packets.forEach((packet) => {
      const target = new THREE.Vector3(packet.position[0], packet.position[1], packet.position[2])
      const node = new THREE.Group()
      node.position.copy(target)
      node.userData.objectId = packet.id
      node.userData.basePosition = target.clone()
      node.userData.idlePhase = packet.id.length * 0.13
      node.userData.structural = true
      node.userData.packet = packet
      const color = packet.evidence === "unavailable" ? COLORS.coral : (packet.level === 'source' ? COLORS.pearl : packet.level === 'context' ? COLORS.mint : COLORS.cyan)
      const mesh = new THREE.Mesh(
        new THREE.OctahedronGeometry(packet.level === "source" ? 0.055 : 0.075, 0),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.78, blending: THREE.AdditiveBlending, depthWrite: false }),
      )
      mesh.userData.objectId = packet.id
      node.add(createGlowSprite(glowTexture, color, packet.level === "source" ? 0.12 : 0.16, 0.2), mesh)
      activationGroup.add(node)
      activationMeshes.push(node)
      sourceObjects.set(packet.id, node)
      objectPositions.set(packet.id, target.clone())
      focusTargets.set(packet.id, target.clone())
      addLabel(packet, node, 'packet-label')
      const sourceId = packet.sourceRefs?.[0]
      const sourcePosition = sourceId ? objectPositions.get(sourceId) : undefined
      node.userData.pickProxy = addPickProxy(packet.id, target, packet.level === "source" ? 0.061 : 0.083)
      if (sourcePosition) {
        const flow = { curve: createFlowCurve([sourcePosition.clone(), target.clone()]), phase: 0, basis: "recursive-packet-path" }
        const route = createFlowRoute(flow, color, 0.3, true, "recursive-packet-path")
        route.userData.visibilityId = packet.id
        route.userData.structural = true
        route.userData.evidence = packet.evidence
        activationGroup.add(route)
      }
    })
  }

  projection.contextFragments.forEach((fragment) => {
    const target = new THREE.Vector3(fragment.position[0], fragment.position[1], fragment.position[2])
    const node = new THREE.Group()
    node.position.copy(target)
    node.userData.objectId = fragment.id
    node.userData.basePosition = target.clone()
    node.userData.idlePhase = fragment.order * 0.23
    const fragmentSource = fragment.sourceRefs.find(id => objectPositions.has(id))
    node.userData.eventSeq = fragment.eventSeq
    node.userData.flow = fragmentSource === undefined || !projection.feedback || projection.feedback.label !== 'packingAttached' || !projection.feedback.targets.includes(fragment.id) ? undefined : {
      curve: createFlowCurve(flowPointsFor(fragmentSource, target)),
      phase: (fragment.order * 0.23) % 1,
    }
    node.userData.pickProxy = addPickProxy(fragment.id, target, 0.077)
    const mesh = new THREE.Mesh(fragmentGeometry, new THREE.MeshBasicMaterial({ color: COLORS.pearl, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending }))
    mesh.userData.objectId = fragment.id
    node.add(createGlowSprite(glowTexture, COLORS.pearl, 0.16, 0.2), mesh)
    fragmentGroup.add(node)
    fragmentMeshes.push(node)
    sourceObjects.set(fragment.id, node)
    objectPositions.set(fragment.id, target.clone())
    focusTargets.set(fragment.id, target.clone())
    addLabel(fragment, node, 'fragment-label')
    if (node.userData.flow) {
      const route = createFlowRoute(node.userData.flow, COLORS.pearl, 0.2, true, "context-fragment-source-and-hierarchy-path")
      route.userData.visibilityId = fragment.id
      route.userData.eventSeq = fragment.eventSeq
      route.userData.sourceRefs = fragment.sourceRefs
      route.userData.evidence = fragment.evidence
      fragmentGroup.add(route)
    }
  })

  projection.contextFragments.forEach((fragment, index) => {
    if (fragment.status !== 'attached' && fragment.status !== 'submitted') return
    const angle = (index / Math.max(projection.contextFragments.length, 1)) * Math.PI * 2
    const center = corePosition.clone().add(new THREE.Vector3(Math.cos(angle) * 0.18, Math.sin(angle) * 0.14, (index % 2 ? 0.08 : -0.08)))
    const coreFragment = createCoreLattice(center, COLORS.pearl, 0.28)
    coreFragment.userData.objectId = fragment.id
    coreFragment.userData.eventSeq = fragment.eventSeq
    coreFragment.userData.fragmentOrder = fragment.order
    coreFragment.userData.pickProxy = addPickProxy(fragment.id, center, 0.12)
    coreFragmentLayer.add(coreFragment)
    coreFragmentMeshes.push(coreFragment)
  })
  const feedback = projection.feedback
  if (feedback) {
    canvas.dataset.cursorStep = String(feedback.eventSeq)
    if (feedback.sessionSeq !== undefined) canvas.dataset.sessionSeq = String(feedback.sessionSeq)
    else delete canvas.dataset.sessionSeq
    if (feedback.edge) canvas.dataset.currentEdge = feedback.edge.id
    else delete canvas.dataset.currentEdge
    const orders = new Map(projection.contextFragments.map(f => [f.id,f.order]))
    for (const id of feedback.targets) {
      const position = objectPositions.get(id)
      if (!position) continue
      const marker = createStepMarker(orders.has(id) && feedback.label === 'stageCompiled' ? String(orders.get(id)) : feedback.glyph)
      if (!marker) continue
      marker.position.copy(position)
      marker.position.y += id === projection.aggregationCore.id ? 0.52 : 0.17
      stepGroup.add(marker)
      const label = labelObjects.get(id)
      if (label) label.element.dataset.cursorStep = String(feedback.eventSeq)
    }
  } else {
    delete canvas.dataset.cursorStep
    delete canvas.dataset.sessionSeq
    delete canvas.dataset.currentEdge
  }
  return { activationMeshes, fragmentMeshes, coreFragmentMeshes }
}
