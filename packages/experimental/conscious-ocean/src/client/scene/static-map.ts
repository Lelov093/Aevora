/** Stable regional geometry and state-colored source meshes. */
import type { DisplayName } from '../display-labels.ts'
import type { OceanVector3 } from '../renderer.ts'
import * as THREE from 'three'
import type { DisplayProjection } from '../display-projection.ts'
import type { SceneResources } from './scene-resources.ts'
import type { resolveRenderProfile } from './render-profile.ts'
import { COLORS, regionColor, seededRandom, vector, colorForSource, createGlowSprite, createNeuronNode, createSparseSourceInstances, createCoreHelix, createCoreLattice, createFiberLine, createNeighborhoodCore, createRegionCore, createParticleField } from './scene-primitives.ts'
function buildBackground(backgroundGroup: THREE.Group, seed: number, backgroundCount: number) {
  const random = seededRandom(seed)
  const backgroundPositions = new Float32Array(backgroundCount * 3)
  const backgroundColors = new Float32Array(backgroundCount * 3)
  const backgroundColor = new THREE.Color(COLORS.white)
  for (let index = 0; index < backgroundCount; index += 1) {
    backgroundPositions[index * 3] = (random() - 0.5) * 14
    backgroundPositions[index * 3 + 1] = (random() - 0.5) * 8
    backgroundPositions[index * 3 + 2] = (random() - 0.5) * 5
    const brightness = 0.12 + random() * 0.38
    backgroundColors[index * 3] = backgroundColor.r * brightness
    backgroundColors[index * 3 + 1] = backgroundColor.g * brightness
    backgroundColors[index * 3 + 2] = backgroundColor.b * brightness
  }
  const backgroundGeometry = new THREE.BufferGeometry()
  backgroundGeometry.setAttribute("position", new THREE.BufferAttribute(backgroundPositions, 3))
  backgroundGeometry.setAttribute("color", new THREE.BufferAttribute(backgroundColors, 3))
  backgroundGroup.add(new THREE.Points(
    backgroundGeometry,
    new THREE.PointsMaterial({ size: 0.028, vertexColors: true, transparent: true, opacity: 0.58, depthWrite: false, blending: THREE.AdditiveBlending }),
  ))
}

/** @param res - Viewport resources. @param projection - Stable map coordinates and names. @param renderProfile - Geometry detail tier. @returns Objects animated for the lifetime of this map. */
export function buildStaticMap(res: SceneResources, projection: DisplayProjection, renderProfile: ReturnType<typeof resolveRenderProfile>) {
  const { regionGroup, neighborhoodGroup, coreGroup, corePosition, glowTexture, sourceObjects, objectPositions, focusTargets } = res
  const { addLabel, addPickProxy } = res.mapIndex
  const regionById = new Map(projection.regions.map(region => [region.id, region]))
  const regionFields: THREE.Group[] = [], regionCores: THREE.Group[] = [], neighborhoodCores: THREE.Group[] = []
  const coreHelices: THREE.Line[] = []
  corePosition.copy(vector(projection.aggregationCore))
  coreGroup.userData.objectId = projection.aggregationCore.id
  buildBackground(res.backgroundGroup, projection.layout.seed, renderProfile.backgroundParticleCount)
  addPickProxy(projection.aggregationCore.id, corePosition, 0.46)
  const coreGlow = createGlowSprite(glowTexture, COLORS.cyan, 1.2, 0.58)
  coreGlow.position.copy(corePosition)
  coreGroup.add(coreGlow)
  const coreHalo = createGlowSprite(glowTexture, COLORS.violet, 2.2, 0.13)
  coreHalo.position.copy(corePosition)
  coreGroup.add(coreHalo)
  const coreShell = new THREE.Mesh(
    new THREE.DodecahedronGeometry(0.46, 1),
    new THREE.MeshBasicMaterial({ color: COLORS.sky, wireframe: true, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false }),
  )
  coreShell.position.copy(corePosition)
  coreGroup.add(coreShell)
  coreGroup.add(createCoreLattice(corePosition, COLORS.cyan, 1.12))
  const coreSphere = new THREE.Mesh(
    new THREE.TetrahedronGeometry(0.08, 0),
    new THREE.MeshBasicMaterial({ color: COLORS.pearl, transparent: true, opacity: 0.95 }),
  )
  coreSphere.position.copy(corePosition)
  coreSphere.userData.objectId = projection.aggregationCore.id
  coreGroup.add(coreSphere)
  addLabel(projection.aggregationCore, coreSphere, 'core-label', true)
  sourceObjects.set(projection.aggregationCore.id, coreGroup)
  objectPositions.set(projection.aggregationCore.id, corePosition.clone())
  focusTargets.set(projection.aggregationCore.id, corePosition.clone())
  const coreParticles = createParticleField(
    { anchor: corePosition.toArray(), colorToken: "memory" },
    projection.layout.seed + 99,
    renderProfile.coreParticleCount,
  )
  coreParticles.scale.setScalar(1.3)
  coreGroup.add(coreParticles)
  coreHelices.push(createCoreHelix(corePosition, COLORS.cyan, 0))
  coreHelices.push(createCoreHelix(corePosition, COLORS.violet, Math.PI))
  coreHelices.forEach((helix) => coreGroup.add(helix))

  const coreRings: THREE.Mesh[] = []
  for (let index = 0; index < 4; index += 1) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.25 + index * 0.09, 0.255 + index * 0.09, 64),
      new THREE.MeshBasicMaterial({
        color: index % 2 === 0 ? COLORS.cyan : COLORS.violet,
        transparent: true,
        opacity: 0.24 - index * 0.035,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    )
    ring.position.copy(corePosition)
    ring.rotation.x = Math.PI / 2 + index * 0.24
    ring.rotation.z = index * 0.3
    ring.userData.basis = "visual-structure"
    coreGroup.add(ring)
    coreRings.push(ring)
  }

  projection.regions.forEach((region, index) => {
    const field = createParticleField(region, projection.layout.seed + index * 17, renderProfile.regionParticleCount)
    regionGroup.add(field)
    regionFields.push(field)
    const color = regionColor[region.colorToken ?? ''] || COLORS.cyan
    const regionPosition = vector(region)
    const regionAura = createGlowSprite(glowTexture, color, 1.08, 0.11)
    regionAura.position.copy(regionPosition)
    regionGroup.add(regionAura)
    const regionCoreObject = createRegionCore(region, color, glowTexture)
    regionGroup.add(regionCoreObject)
    regionCores.push(regionCoreObject)
    addPickProxy(region.id, regionPosition, 0.4)
    sourceObjects.set(region.id, regionCoreObject)
    objectPositions.set(region.id, regionPosition.clone())
    focusTargets.set(region.id, regionPosition.clone())
    addLabel(region, regionCoreObject, 'region-label', true)
  })

  const regionPositions = projection.regions.map((region) => objectPositions.get(region.id)).filter(position => position !== undefined)
  regionPositions.forEach((position, index) => {
    const next = regionPositions[(index + 1) % regionPositions.length]
    if (!next || regionPositions.length < 2) return
    const midpoint = position.clone().lerp(next, 0.5)
    midpoint.z += (index % 2 === 0 ? 0.12 : -0.12)
    const fiber = createFiberLine([position.clone(), midpoint, next.clone()], COLORS.sky, 0.075, "visual-structure")
    regionGroup.add(fiber)
  })

  projection.neighborhoods.forEach((neighborhood) => {
    const region = regionById.get(neighborhood.regionId)
    const color = regionColor[region?.colorToken ?? ''] || COLORS.cyan
    const neighborhoodCoreObject = createNeighborhoodCore(neighborhood, color, glowTexture)
    neighborhoodGroup.add(neighborhoodCoreObject)
    neighborhoodCores.push(neighborhoodCoreObject)
    const neighborhoodPosition = vector(neighborhood)
    addPickProxy(neighborhood.id, neighborhoodPosition, 0.2)
    sourceObjects.set(neighborhood.id, neighborhoodCoreObject)
    objectPositions.set(neighborhood.id, neighborhoodPosition.clone())
    focusTargets.set(neighborhood.id, neighborhoodPosition.clone())
    addLabel(neighborhood, neighborhoodCoreObject, 'neighborhood-label')
    const regionPosition = objectPositions.get(neighborhood.regionId)
    if (regionPosition) {
      const route = createFiberLine([neighborhoodPosition.clone(), regionPosition.clone()], color, 0.15, "hierarchy-structure")
      neighborhoodGroup.add(route)
    }
  })

  return { regionFields, regionCores, neighborhoodCores, coreRings, coreHelices, coreGlow, coreHalo, coreSphere, coreShell }
}

/** @param res - Viewport resources. @param projection - Source positions and visible states. @param renderProfile - Geometry detail tier. @returns Source meshes used for picking and motion. */
export function buildSourceMap(res: SceneResources, projection: DisplayProjection, renderProfile: ReturnType<typeof resolveRenderProfile>) {
  const { sourceGroup, sourceRoutes, pickGeometry, pickMaterial, glowTexture, sourceObjects, objectPositions, focusTargets, sourceIndex } = res
  const { addPickProxy, addLabel } = sourceIndex
  const neuronNodes: THREE.Group[] = []
  let instancedSources: (ReturnType<typeof createSparseSourceInstances> & { pickMesh: THREE.InstancedMesh }) | undefined
  const useInstancedSources = renderProfile.tier === "sparse" && projection.sources.length >= 96
  if (useInstancedSources) {
    const instances = createSparseSourceInstances(projection.sources)
    sourceGroup.add(instances.mesh)
    const pickMesh = new THREE.InstancedMesh(pickGeometry, pickMaterial, projection.sources.length)
    const pickDummy = new THREE.Object3D()
    projection.sources.forEach((source, index) => {
      pickDummy.position.copy(vector(source))
      pickDummy.scale.setScalar(source.state === "omitted" ? 0.076 : 0.093)
      pickDummy.updateMatrix()
      pickMesh.setMatrixAt(index, pickDummy.matrix)
    })
    pickMesh.instanceMatrix.needsUpdate = true
    pickMesh.computeBoundingSphere()
    pickMesh.userData.pickable = true
    pickMesh.userData.pickEnabled = true
    pickMesh.userData.instancedSourceIds = projection.sources.map((source) => source.id)
    sourceIndex.picks.add(pickMesh)
    instancedSources = { ...instances, pickMesh }
  }
  projection.sources.forEach((source) => {
    const color = colorForSource(source)
    const neuron = useInstancedSources
      ? new THREE.Group()
      : createNeuronNode(source, color, projection.layout.seed + source.id.length * 19, glowTexture, renderProfile)
    neuron.position.copy(vector(source))
    neuron.userData.objectId = source.id
    if (!useInstancedSources) {
      sourceGroup.add(neuron)
      neuronNodes.push(neuron)
    }
    if (!useInstancedSources) addPickProxy(source.id, vector(source), source.state === "omitted" ? 0.16 : 0.22)
    sourceObjects.set(source.id, neuron)
    objectPositions.set(source.id, neuron.position.clone())
    focusTargets.set(source.id, neuron.position.clone())
    addLabel(source, neuron, 'source-label')
    const neighborhoodPosition = source.neighborhoodId === undefined ? undefined : objectPositions.get(source.neighborhoodId)
    if (neighborhoodPosition) {
      const route = createFiberLine([neuron.position.clone(), neighborhoodPosition.clone()], color, 0.12, "hierarchy-structure")
      sourceRoutes.add(route)
    }
  })

  return { neuronNodes, instancedSources }
}

function sameItems<T>(left:readonly T[], right:readonly T[], equal:(a:T,b:T)=>boolean) {
  return left === right || left.length === right.length && left.every((item,index)=>equal(item,right[index]!))
}
function sameName(a:DisplayName,b:DisplayName) {
  return a.id===b.id && a.label===b.label && a.labelQualifier===b.labelQualifier
}
function samePosition(a:OceanVector3,b:OceanVector3) {
  return a[0]===b[0] && a[1]===b[1] && a[2]===b[2]
}

/** Compare the values used to construct regional geometry, labels and the positioned core. */
export function sameStaticMap(a:DisplayProjection,b:DisplayProjection) {
  return a.layout.seed===b.layout.seed && sameName(a.aggregationCore,b.aggregationCore)
    && samePosition(a.aggregationCore.position,b.aggregationCore.position)
    && sameItems(a.regions,b.regions,(x,y)=>sameName(x,y) && x.colorToken===y.colorToken && samePosition(x.anchor,y.anchor))
    && sameItems(a.neighborhoods,b.neighborhoods,(x,y)=>sameName(x,y) && x.regionId===y.regionId && samePosition(x.center,y.center))
}

/** Compare the state, placement and hierarchy consumed by source meshes and their picking targets. */
export function sameSourceMap(a:DisplayProjection['sources'],b:DisplayProjection['sources']) {
  return sameItems(a,b,(x,y)=>sameName(x,y) && x.state===y.state && x.regionId===y.regionId
    && x.neighborhoodId===y.neighborhoodId && samePosition(x.position,y.position))
}
