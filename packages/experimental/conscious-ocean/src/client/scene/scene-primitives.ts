/** Three.js geometry and label constructors for the map and request layers. */
import * as THREE from 'three'
import type { DisplayName } from '../display-labels.ts'
import type { DisplayNeighborhood, DisplayRegion, DisplaySource } from '../display-projection.ts'
import type { OceanVector3 } from '../renderer.ts'
import type { RegionColor } from './visual-tokens.ts'
import type { resolveRenderProfile } from "./render-profile.ts"
import { positionOf } from "./world-layout.ts"

export const COLORS = {
  cyan: 0x38efff,
  mint: 0xa8ffe1,
  pearl: 0xfcfec4,
  warm: 0xffd9b5,
  coral: 0xfcaec1,
  violet: 0xeed0f2,
  sky: 0x96dff5,
  white: 0xe8fbff,
  dim: 0x50758b,
}

export const regionColor: Readonly<Record<string, number>> = {
  memory: COLORS.cyan,
  persona: COLORS.violet,
  goal: COLORS.warm,
  plan: COLORS.pearl,
  skill: COLORS.mint,
  tool: COLORS.sky,
  session: COLORS.white,
  environment: COLORS.warm,
}

export function seededRandom(seed: number) {
  let value = seed >>> 0
  return function random() {
    value += 0x6d2b79f5
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function vector(item: Parameters<typeof positionOf>[0]) {
  const value = positionOf(item)
  return new THREE.Vector3(value[0], value[1], value[2])
}

export function colorForSource(source: DisplaySource) {
  if (source.state === 'denied' || source.state === 'omitted') return COLORS.coral
  if (source.state === 'discovered') return COLORS.sky
  if (source.state === 'assessed') return COLORS.violet
  if (source.state === 'active') return COLORS.mint
  if (source.state === 'selected') return COLORS.pearl
  const regionId = String(source.regionId).replace("region:", "")
  return regionColor[regionId] || COLORS.white
}

export function createGlowTexture() {
  const canvas = document.createElement("canvas")
  canvas.width = 128
  canvas.height = 128
  const context = canvas.getContext("2d")
  if (!context) return null
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, "rgba(255,255,255,1)")
  gradient.addColorStop(0.18, "rgba(255,255,255,0.92)")
  gradient.addColorStop(0.46, "rgba(255,255,255,0.28)")
  gradient.addColorStop(1, "rgba(255,255,255,0)")
  context.fillStyle = gradient
  context.fillRect(0, 0, 128, 128)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

export function createGlowSprite(texture: THREE.CanvasTexture | null, color: number, size: number, opacity: number) {
  const material = new THREE.SpriteMaterial({
    map: texture,
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
  material.userData.baseOpacity = opacity
  const sprite = new THREE.Sprite(material)
  sprite.visible = texture !== null
  sprite.scale.set(size, size, 1)
  return sprite
}

export function createNeuronNode(source: DisplaySource, color: number, seed: number, glowTexture: THREE.CanvasTexture | null, renderProfile: ReturnType<typeof resolveRenderProfile>) {
  const random = seededRandom(seed)
  const group = new THREE.Group()
  group.position.copy(vector(source))
  group.userData.objectId = source.id
  const shell = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.14, renderProfile.sourceShellDetail),
    new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: source.state === "omitted" ? 0.18 : 0.42, depthWrite: false }),
  )
  const halo = renderProfile.sourceHalo
    ? createGlowSprite(glowTexture, color, source.state === "omitted" ? 0.26 : 0.42, source.state === "omitted" ? 0.22 : 0.55)
    : new THREE.Group()
  const core = renderProfile.sourceCore
    ? new THREE.Mesh(
      new THREE.TetrahedronGeometry(0.064, 0),
      new THREE.MeshBasicMaterial({ color: source.state === "omitted" ? COLORS.coral : COLORS.pearl, transparent: true, opacity: source.state === "omitted" ? 0.48 : 0.98 }),
    )
    : new THREE.Group()
  const orbitRings = []
  for (let index = 0; index < renderProfile.sourceOrbitCount; index += 1) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.16 + index * 0.045, 0.004, 8, renderProfile.sourceRingSegments),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.34 - index * 0.09, blending: THREE.AdditiveBlending, depthWrite: false }),
    )
    ring.rotation.x = Math.PI / 2 + index * 0.58
    ring.rotation.z = random() * Math.PI
    group.add(ring)
    orbitRings.push(ring)
  }
  const synapses = new THREE.Group()
  for (let index = 0; index < renderProfile.sourceSynapseCount; index += 1) {
    const angle = random() * Math.PI * 2
    const radius = 0.18 + random() * 0.15
    const end = new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.72, (random() - 0.5) * 0.18)
    const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), end])
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false }))
    line.userData.basis = "visual-decoration"
    synapses.add(line)
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending }))
    tip.position.copy(end)
    synapses.add(tip)
  }
  const particleCount = renderProfile.sourceParticleCount
  const positions = new Float32Array(particleCount * 3)
  const particleColors = new Float32Array(particleCount * 3)
  const baseColor = new THREE.Color(color)
  for (let index = 0; index < particleCount; index += 1) {
    const angle = random() * Math.PI * 2
    const radius = 0.18 + random() * 0.18
    positions[index * 3] = Math.cos(angle) * radius
    positions[index * 3 + 1] = Math.sin(angle) * radius * 0.76
    positions[index * 3 + 2] = (random() - 0.5) * 0.36
    const brightness = 0.42 + random() * 0.58
    particleColors[index * 3] = baseColor.r * brightness
    particleColors[index * 3 + 1] = baseColor.g * brightness
    particleColors[index * 3 + 2] = baseColor.b * brightness
  }
  const particleGeometry = new THREE.BufferGeometry()
  particleGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3))
  particleGeometry.setAttribute("color", new THREE.BufferAttribute(particleColors, 3))
  const particles = new THREE.Points(particleGeometry, new THREE.PointsMaterial({ size: 0.018, vertexColors: true, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false }))
  group.userData.neuron = { core, halo, shell, orbitRings, phase: random() * Math.PI * 2 }
  group.add(particles, synapses, shell, halo, core)
  return group
}

export function createSparseSourceInstances(sources: readonly DisplaySource[]) {
  const geometry = new THREE.TetrahedronGeometry(0.076, 0)
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
  const mesh = new THREE.InstancedMesh(geometry, material, sources.length)
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  const dummy = new THREE.Object3D()
  const ids: string[] = []
  const baseScales: number[] = []
  const phases: number[] = []
  sources.forEach((source, index) => {
    const position = vector(source)
    const color = new THREE.Color(source.state === "omitted" ? COLORS.coral : colorForSource(source))
    const scale = source.state === "omitted" ? 0.82 : 1
    dummy.position.copy(position)
    dummy.scale.setScalar(scale)
    dummy.updateMatrix()
    mesh.setMatrixAt(index, dummy.matrix)
    mesh.setColorAt(index, color)
    ids.push(source.id)
    baseScales.push(scale)
    phases.push((index * 0.47 + source.id.length * 0.11) % (Math.PI * 2))
  })
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.computeBoundingSphere()
  mesh.userData.basis = "source-node-instanced"
  mesh.userData.instancedSourceIds = ids
  return { mesh, ids, baseScales, phases, dummy }
}

export function createCoreHelix(center: THREE.Vector3, color: number, phase: number) {
  const points: THREE.Vector3[] = []
  for (let index = 0; index <= 42; index += 1) {
    const progress = index / 42
    const angle = progress * Math.PI * 4 + phase
    const radius = 0.34 + Math.sin(progress * Math.PI) * 0.08
    points.push(new THREE.Vector3(
      center.x + Math.cos(angle) * radius,
      center.y + (progress - 0.5) * 0.72,
      center.z + Math.sin(angle) * radius,
    ))
  }
  const geometry = new THREE.BufferGeometry().setFromPoints(points)
  const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }))
  line.userData.basis = "visual-decoration"
  return line
}

export function createCoreLattice(center: THREE.Vector3, color: number, scale = 1) {
  const group = new THREE.Group()
  group.position.copy(center)
  const outer = new THREE.DodecahedronGeometry(0.34 * scale, 1)
  const outerMesh = new THREE.Mesh(outer, new THREE.MeshBasicMaterial({
    color,
    wireframe: true,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }))
  outerMesh.userData.basis = "visual-structure"
  const inner = new THREE.OctahedronGeometry(0.2 * scale, 1)
  const innerMesh = new THREE.Mesh(inner, new THREE.MeshBasicMaterial({
    color: COLORS.pearl,
    wireframe: true,
    transparent: true,
    opacity: 0.28,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }))
  innerMesh.userData.basis = "visual-structure"
  group.add(outerMesh, innerMesh)
  return group
}

export function createFiberLine(points: THREE.Vector3[], color: number, opacity: number, basis: string) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.18)
  const geometry = new THREE.BufferGeometry().setFromPoints(curve.getPoints(32))
  const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }))
  line.userData.basis = basis
  return line
}

export function createNeighborhoodCore(neighborhood: DisplayNeighborhood, color: number, glowTexture: THREE.CanvasTexture | null) {
  const group = new THREE.Group()
  group.position.copy(vector(neighborhood))
  group.userData.objectId = neighborhood.id
  group.userData.neighborhoodCore = true
  const core = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.105, 1),
    new THREE.MeshBasicMaterial({ color: COLORS.pearl, wireframe: true, transparent: true, opacity: 0.54, depthWrite: false }),
  )
  const lens = new THREE.Mesh(
    new THREE.TorusGeometry(0.16, 0.006, 8, 32),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.34, blending: THREE.AdditiveBlending, depthWrite: false }),
  )
  lens.rotation.x = 0.7
  const halo = createGlowSprite(glowTexture, color, 0.34, 0.2)
  group.add(core, lens, halo)
  group.userData.neighborhood = { core, lens, halo, phase: String(neighborhood.id).length * 0.17 }
  return group
}

export function createRegionCore(region: DisplayRegion, color: number, glowTexture: THREE.CanvasTexture | null) {
  const group = new THREE.Group()
  group.position.copy(vector(region))
  group.userData.objectId = region.id
  group.userData.regionCore = true
  const core = new THREE.Mesh(
    new THREE.DodecahedronGeometry(0.26, 1),
    new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.22, depthWrite: false }),
  )
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.35, 0.005, 8, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending, depthWrite: false }),
  )
  ring.rotation.x = 0.75
  const halo = createGlowSprite(glowTexture, color, 0.54, 0.14)
  group.add(core, ring, halo)
  group.userData.region = { core, ring, halo, phase: String(region.id).length * 0.11 }
  return group
}

export function flowPosition(flow: { curve: THREE.CatmullRomCurve3 }, progress: number) {
  const value = Math.max(0, Math.min(1, progress))
  return flow.curve.getPointAt(value)
}

export function createParticleField(region: { anchor: OceanVector3; colorToken?: RegionColor | undefined }, seed: number, count = 260) {
  const random = seededRandom(seed)
  const center = vector(region)
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const color = new THREE.Color(regionColor[region.colorToken ?? ''] || COLORS.cyan)
  for (let index = 0; index < count; index += 1) {
    const angle = random() * Math.PI * 2
    const radius = Math.pow(random(), 0.62) * 0.72
    const depth = (random() - 0.5) * 0.8
    positions[index * 3] = Math.cos(angle) * radius
    positions[index * 3 + 1] = Math.sin(angle) * radius * 0.72
    positions[index * 3 + 2] = depth
    const brightness = 0.42 + random() * 0.58
    colors[index * 3] = color.r * brightness
    colors[index * 3 + 1] = color.g * brightness
    colors[index * 3 + 2] = color.b * brightness
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3))
  const material = new THREE.PointsMaterial({
    size: 0.035,
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const field = new THREE.Group()
  field.position.copy(center)
  field.add(new THREE.Points(geometry, material))
  return field
}

export function createRelationLine(from: THREE.Vector3, to: THREE.Vector3, color: number, opacity: number, dashed: boolean) {
  const mid = from.clone().lerp(to, 0.5)
  mid.y += 0.12
  const geometry = new THREE.BufferGeometry().setFromPoints([from, mid, to])
  const material = dashed
    ? new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 0.08, gapSize: 0.06, depthWrite: false })
    : new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
  const line = new THREE.Line(geometry, material)
  if (dashed) line.computeLineDistances()
  line.userData.basis = "recorded-relation"
  return line
}

export function createFlowCurve(points: THREE.Vector3[]) {
  return new THREE.CatmullRomCurve3(points.map((point) => point.clone()), false, "centripetal", 0.18)
}

export function createFlowRoute(flow: { curve: THREE.CatmullRomCurve3 }, color: number, opacity: number, dashed: boolean, basis: string) {
  const geometry = new THREE.BufferGeometry().setFromPoints(flow.curve.getPoints(48))
  const material = dashed
    ? new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 0.07, gapSize: 0.055, depthWrite: false })
    : new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
  const line = new THREE.Line(geometry, material)
  if (dashed) line.computeLineDistances()
  line.userData.basis = basis
  line.userData.flowRoute = true
  return line
}

export function createLabel({ id, label: text, labelQualifier }: DisplayName, className: string) {
  const label = document.createElement("button")
  label.type = "button"
  label.className = `world-label ${className}`
  label.hidden = true
  label.dataset.objectId = id
  label.title = text
  label.setAttribute("aria-label", text)
  label.setAttribute("aria-pressed", "false")
  if (labelQualifier) {
    const suffix = ` · ${labelQualifier}`
    const name = document.createElement('span')
    name.className = 'world-label-name'
    name.textContent = text.slice(0, -suffix.length)
    const qualifier = document.createElement('span')
    qualifier.className = 'world-label-qualifier'
    qualifier.textContent = suffix
    label.classList.add('world-label-qualified')
    label.append(name, qualifier)
  } else {
    label.textContent = text
  }
  return label
}
