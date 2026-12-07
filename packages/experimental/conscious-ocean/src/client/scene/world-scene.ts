/** Three.js viewport, camera, input handling and layer lifetime. */
import * as THREE from 'three'
import type { DisplayProjection } from '../display-projection.ts'
import { showsFragments, showsProjections } from '../object-presentation.ts'
import type { OceanCameraState, OceanRendererFailure, OceanRendererViewport, OceanSceneMode, OceanVisualSettings } from '../renderer.ts'
import { resolveRenderProfile } from './render-profile.ts'
import { createSceneResources } from './scene-resources.ts'
import type { WorldLabel } from './scene-resources.ts'
import { buildStaticMap, buildSourceMap, sameStaticMap, sameSourceMap } from './static-map.ts'
import { buildRequestOverlay } from './request-overlay.ts'
import { advanceSceneMotion } from './scene-motion.ts'

interface WorldSceneOptions {
  mount: HTMLElement
  labelLayer: HTMLElement
  projection: DisplayProjection
  viewport: OceanRendererViewport
  reducedMotion: boolean
  visualSettings: OceanVisualSettings
  callbacks: {
    onSelect?: (id: string | undefined) => void
    onHover?: (id: string | undefined) => void
    onEnterRequest?: (id: string) => void
    onCameraChange?: (camera: OceanCameraState) => void
    onFailure: (failure: OceanRendererFailure) => void
  }
}

/**
 * @param options - Display projection and viewport resources.
 * @returns A disposable viewport, or undefined when WebGL cannot initialize.
 */
export function createWorldScene(options: WorldSceneOptions) {
  const mount = options.mount
  const labelLayer = options.labelLayer
  let projection = options.projection
  const { callbacks } = options
  let visualSettings = options.visualSettings
  let renderProfile = resolveRenderProfile({
    sourceCount: projection.sources.length,
    regionCount: projection.regions.length,
    neighborhoodCount: projection.neighborhoods?.length || 0,
    projectionCount: projection.activationProjections?.length || 0,
    fragmentCount: projection.contextFragments?.length || 0,
    pixelRatio: options.viewport.devicePixelRatio,
  })
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x020611)
  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 100)
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" })
  } catch (error) {
    callbacks.onFailure({ code: 'webgl2-unavailable', detail: error instanceof Error ? error.message : String(error) })
    return undefined
  }
  renderer.setPixelRatio(renderProfile.maxPixelRatio)
  renderer.setSize(1, 1, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  mount.appendChild(renderer.domElement)

  const res = createSceneResources(labelLayer)
  const { world, corePosition, regionGroup, neighborhoodGroup, relationGroup, activationGroup, sourceGroup, fragmentGroup, coreGroup,
    coreFragmentLayer, pickGroup, backgroundGroup, sourceObjects, focusTargets, labelObjects } = res
  scene.add(world)
  const raycaster = new THREE.Raycaster()
  const pointer = new THREE.Vector2()
  let staticMap = buildStaticMap(res, projection, renderProfile)
  let sources = buildSourceMap(res, projection, renderProfile)
  let overlay = buildRequestOverlay(res, projection, renderer.domElement)
  let stepStarted = performance.now()

  function updateLayers(next: DisplayProjection) {
    const profile = resolveRenderProfile({ sourceCount:next.sources.length, regionCount:next.regions.length,
      neighborhoodCount:next.neighborhoods.length, projectionCount:next.activationProjections.length,
      fragmentCount:next.contextFragments.length, pixelRatio:options.viewport.devicePixelRatio })
    const rebuildMap = profile.tier !== renderProfile.tier || !sameStaticMap(projection, next)
    const rebuildSources = rebuildMap || !sameSourceMap(projection.sources, next.sources)
    res.clearOverlay()
    if (rebuildSources) res.clearSources()
    if (rebuildMap) {
      res.clearMap()
      staticMap = buildStaticMap(res, next, profile)
    }
    if (rebuildSources) sources = buildSourceMap(res, next, profile)
    overlay = buildRequestOverlay(res, next, renderer.domElement)
    projection = next
    renderProfile = profile
    stepStarted = performance.now()
  }

  let width = 1
  let height = 1
  let yaw = 0.25
  let pitch = 0.2
  const defaultDistance = 7.4
  let distance = defaultDistance
  let userZoomed = false
  let target = corePosition.clone()
  const focusOrigin = corePosition.clone()
  const focusGoal = corePosition.clone()
  let focusStartedAt = 0
  let focusTransitionActive = false
  const focusTransitionDuration = 420
  let mode: OceanSceneMode = "galaxy"
  let selectedId: string | undefined
  let hoveredId: string | undefined
  let replayEvent: number | undefined
  let lowMotion = options.reducedMotion
  let paused = false
  let disposed = false
  let autoOrbit = true
  let dragging = false
  let panning = false
  let didDrag = false
  let lastX = 0
  let lastY = 0
  let animationFrame = 0
  const listenerOwner = new AbortController()

  function resize(viewport?: OceanRendererViewport) {
    const bounds = viewport ?? mount.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return
    const cap = renderProfile.tier === 'full' ? 2 : renderProfile.tier === 'compact' ? 1.6 : 1.25
    const ratio = Math.min(viewport?.devicePixelRatio ?? window.devicePixelRatio ?? 1, cap)
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
    const nextWidth = Math.max(Math.round(bounds.width), 1), nextHeight = Math.max(Math.round(bounds.height), 1)
    if (nextWidth !== width || nextHeight !== height) renderer.setSize(nextWidth, nextHeight, false)
    width = nextWidth
    height = nextHeight
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    if (!userZoomed) distance = Math.min(18, defaultDistance * Math.max(1, 1.25 / camera.aspect))
  }

  function applyCamera() {
    const cosPitch = Math.cos(pitch)
    camera.position.set(
      target.x + Math.sin(yaw) * cosPitch * distance,
      target.y + Math.sin(pitch) * distance,
      target.z + Math.cos(yaw) * cosPitch * distance,
    )
    camera.lookAt(target)
    camera.updateMatrixWorld()
  }

  function updateFocusTransition(time: number) {
    if (!focusTransitionActive) return
    const progress = Math.min(1, Math.max(0, (time - focusStartedAt) / focusTransitionDuration))
    const eased = progress * progress * (3 - 2 * progress)
    target.lerpVectors(focusOrigin, focusGoal, eased)
    if (progress >= 1) {
      target.copy(focusGoal)
      focusTransitionActive = false
    }
  }

  function cancelFocusTransition() {
    focusTransitionActive = false
    focusGoal.copy(target)
  }

  function updateLabels() {
    if (labelLayer.hidden) return
    const focused = document.activeElement
    const priority = (entry: WorldLabel) => {
      const id = entry.object.userData.objectId
      if (entry.element === focused) return 5
      if (entry.element.dataset.cursorStep) return 4
      if (id === hoveredId) return 4
      if (id === selectedId) return 3
      return entry.overview ? 2 : 1
    }
    const entries = [...labelObjects.values()].filter(entry => {
      const visible = entry.object.visible && entry.object.parent?.visible !== false
        && (priority(entry) >= 2 || projection.recursiveView)
      if (!visible) entry.element.hidden = true
      return visible
    }).sort((left, right) => priority(right) - priority(left))
    const accepted: { left: number; right: number; top: number; bottom: number }[] = []
    entries.forEach((entry) => {
      const projected = entry.object.position.clone().project(camera)
      const visible = Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1 && Math.abs(projected.z) < 1
      entry.element.hidden = !visible
      if (!visible) return
      const labelWidth = Math.min(entry.width, width * 0.8)
      const x = THREE.MathUtils.clamp((projected.x * 0.5 + 0.5) * width, labelWidth / 2, width - labelWidth / 2)
      const y = (-projected.y * 0.5 + 0.5) * height - (entry.element.classList.contains('core-label') ? 24 : 0)
      const labelHeight = 22
      const box = { left: x - labelWidth / 2, right: x + labelWidth / 2, top: y - labelHeight / 2, bottom: y + labelHeight / 2 }
      const collides = accepted.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)
      if (collides && entry.element !== focused) {
        entry.element.hidden = true
        entry.element.dataset.collided = "true"
        return
      }
      accepted.push(box)
      entry.element.dataset.collided = "false"
      entry.element.style.left = x + "px"
      entry.element.style.top = y + "px"
      entry.element.dataset.selected = entry.object.userData.objectId === selectedId ? "true" : "false"
      entry.element.dataset.hovered = entry.object.userData.objectId === hoveredId ? "true" : "false"
    })
  }

  function objectAt(event: MouseEvent) {
    const bounds = renderer.domElement.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return undefined
    pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1
    pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1
    raycaster.setFromCamera(pointer, camera)
    const hits = raycaster.intersectObjects(pickGroup.children, true)
    const firstHit = hits.find((hit) => hit.object.userData.pickable !== false && hit.object.userData.pickEnabled !== false)
    if (sources.instancedSources && firstHit?.object === sources.instancedSources.pickMesh && firstHit.instanceId !== undefined) {
      return sources.instancedSources.ids[firstHit.instanceId]
    }
    const id: unknown = firstHit?.object.userData.objectId
    return typeof id === 'string' ? id : undefined
  }

  function focus(id: string) {
    const object = sourceObjects.get(id)
    const position = object?.userData.basePosition ? object.position : focusTargets.get(id)
    if (!position) return
    focusOrigin.copy(target)
    focusGoal.copy(position)
    focusStartedAt = performance.now()
    focusTransitionActive = !lowMotion && !focusOrigin.equals(focusGoal)
    if (!focusTransitionActive) target.copy(focusGoal)
    emitCamera()
  }

  function setSelection(id: string | undefined, shouldFocus: boolean, notify = true) {
    const previousId = selectedId
    selectedId = id
    sourceObjects.forEach((object, objectId) => {
      object.userData.selected = objectId === id
    })
    if (previousId !== undefined && previousId !== id) labelObjects.get(previousId)?.element.setAttribute('aria-pressed', 'false')
    if (id !== undefined) labelObjects.get(id)?.element.setAttribute('aria-pressed', 'true')
    if (notify) callbacks.onSelect?.(id)
    if (shouldFocus && id !== undefined) focus(id)
  }

  function setHover(id: string | undefined) {
    if (id === hoveredId) return
    hoveredId = id
    sourceObjects.forEach((object, objectId) => {
      object.userData.hovered = objectId === hoveredId
    })
    labelObjects.forEach((entry) => {
      entry.element.dataset.hovered = entry.object.userData.objectId === hoveredId ? "true" : "false"
    })
    callbacks.onHover?.(hoveredId)
  }

  function setGroupOpacity(group: THREE.Group, factor: number) {
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points || object instanceof THREE.Sprite)) return
      const materials: THREE.Material[] = Array.isArray(object.material) ? object.material : [object.material]
      materials.forEach((material) => {
        if (material.userData.baseOpacity === undefined) material.userData.baseOpacity = material.opacity
        material.opacity = material.userData.baseOpacity * factor
      })
    })
  }

  function currentEventSeq() {
    return replayEvent ?? projection.traceEvents.at(-1)?.eventSeq ?? -Infinity
  }

  function applyEventVisibility() {
    const seq = currentEventSeq()
    for (const group of [activationGroup, fragmentGroup, coreFragmentLayer]) {
      for (const object of group.children) {
        const { eventSeq, structural, pickProxy } = object.userData
        object.visible = mode !== 'replay' || structural === true || (typeof eventSeq === 'number' && eventSeq <= seq)
        if (pickProxy) pickProxy.userData.pickEnabled = object.visible && group.visible
      }
    }
    const hovered = hoveredId ? sourceObjects.get(hoveredId) : undefined
    if (hovered && (!hovered.visible || hovered.parent?.visible === false)) setHover(undefined)
  }

  function applyMode(nextMode: OceanSceneMode) {
    mode = nextMode
    regionGroup.visible = true
    neighborhoodGroup.visible = true
    relationGroup.visible = true
    setGroupOpacity(regionGroup, nextMode === 'galaxy' ? 1 : nextMode === 'context' ? 0.28 : 0.56)
    setGroupOpacity(neighborhoodGroup, nextMode === "galaxy" ? 1 : 0.72)
    setGroupOpacity(res.sourceRoutes, nextMode === "galaxy" ? 1 : 0.72)
    setGroupOpacity(relationGroup, nextMode === "galaxy" ? 1 : 0.5)
    activationGroup.visible = showsProjections(nextMode, projection.recursiveView)
    fragmentGroup.visible = showsFragments(nextMode, projection.recursiveView)
    coreFragmentLayer.visible = fragmentGroup.visible
    applyEventVisibility()
    applyParticleOpacity()
  }

  function applyParticleOpacity() {
    const density = THREE.MathUtils.clamp(visualSettings.particleDensity, 0, 1.2)
    for (const group of [backgroundGroup, regionGroup, sourceGroup, coreGroup]) {
      group.traverse(object => {
        if (!(object instanceof THREE.Points) || !(object.material instanceof THREE.PointsMaterial)) return
        const material = object.material
        material.userData.baseOpacity ??= material.opacity
        const regionFactor = group === regionGroup && mode !== 'galaxy' ? 0.56 : 1
        material.opacity = Math.min(1, material.userData.baseOpacity * density * regionFactor)
      })
    }
  }

  function animate() {
    if (paused || disposed) return
    const now = performance.now()
    const time = options.reducedMotion ? 0 : now
    const motionFactor = options.reducedMotion ? 0 : (lowMotion ? 0.2 : 1) * visualSettings.motionIntensity
    const progress = lowMotion || motionFactor === 0 ? 1 : Math.min(1,(now-stepStarted)*motionFactor/900)
    advanceSceneMotion(res, staticMap, sources, overlay, { time, progress, motionFactor, selectedId, hoveredId, yaw })
    if (!lowMotion && !dragging && !panning && autoOrbit) yaw += 0.0007 * motionFactor
    const focusing = focusTransitionActive
    updateFocusTransition(now)
    applyCamera()
    updateLabels()
    try {
      renderer.render(scene, camera)
    } catch (error) {
      setPaused(true)
      callbacks.onFailure({ code: 'render-failed', detail: error instanceof Error ? error.message : String(error) })
      return
    }
    if (focusing && !focusTransitionActive) emitCamera()
    if (!paused && !disposed) animationFrame = requestAnimationFrame(animate)
  }

  function onPointerDown(event: PointerEvent) {
    cancelFocusTransition()
    panning = event.button === 1 || event.shiftKey
    dragging = !panning
    didDrag = false
    lastX = event.clientX
    lastY = event.clientY
    renderer.domElement.setPointerCapture?.(event.pointerId)
  }

  function onPointerMove(event: PointerEvent) {
    if (!dragging && !panning) {
      const hoverId = objectAt(event)
      setHover(hoverId)
      renderer.domElement.style.cursor = hoverId ? "pointer" : "grab"
      return
    }
    const deltaX = event.clientX - lastX
    const deltaY = event.clientY - lastY
    if (Math.abs(deltaX) + Math.abs(deltaY) > 2) didDrag = true
    if (panning) {
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0)
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1)
      const panScale = distance * 0.0018
      target.addScaledVector(right, -deltaX * panScale)
      target.addScaledVector(up, deltaY * panScale)
    } else {
      yaw -= deltaX * 0.006
      pitch = Math.max(-1.15, Math.min(1.15, pitch + deltaY * 0.004))
    }
    lastX = event.clientX
    lastY = event.clientY
  }

  function onPointerUp(event: PointerEvent) {
    dragging = false
    panning = false
    if (renderer.domElement.hasPointerCapture?.(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId)
    emitCamera()
    renderer.domElement.style.cursor = hoveredId ? "pointer" : "grab"
  }

  function onClick(event: MouseEvent) {
    if (didDrag) {
      didDrag = false
      return
    }
    const id = objectAt(event)
    if (id) setSelection(id, false)
  }

  function onDoubleClick(event: MouseEvent) {
    if (didDrag) {
      didDrag = false
      return
    }
    const id = objectAt(event)
    if (id) callbacks.onEnterRequest?.(id)
  }

  function onWheel(event: WheelEvent) {
    event.preventDefault()
    cancelFocusTransition()
    userZoomed = true
    distance = Math.max(2.6, Math.min(18, distance + event.deltaY * 0.006))
    emitCamera()
  }

  const { signal } = listenerOwner
  const canvas = renderer.domElement
  const labelId = (target: EventTarget | null) => target instanceof Element
    ? target.closest<HTMLElement>("[data-object-id]")?.dataset.objectId
    : undefined
  canvas.addEventListener("pointerdown", onPointerDown, { signal })
  canvas.addEventListener("pointermove", onPointerMove, { signal })
  canvas.addEventListener("pointerup", onPointerUp, { signal })
  canvas.addEventListener("pointercancel", onPointerUp, { signal })
  canvas.addEventListener("pointerleave", () => { setHover(undefined); canvas.style.cursor = "grab"; }, { signal })
  canvas.addEventListener("click", onClick, { signal })
  canvas.addEventListener("dblclick", onDoubleClick, { signal })
  canvas.addEventListener("wheel", onWheel, { passive: false, signal })
  canvas.addEventListener("webglcontextlost", () => {
    setPaused(true)
    callbacks.onFailure({ code: 'context-lost' })
  }, { signal })
  labelLayer.addEventListener("click", event => {
    const id = labelId(event.target)
    if (id) setSelection(id, false)
  }, { signal })
  labelLayer.addEventListener("dblclick", event => {
    const id = labelId(event.target)
    if (id) callbacks.onEnterRequest?.(id)
  }, { signal })
  labelLayer.addEventListener("keydown", event => {
    const id = labelId(event.target)
    if (id && event.key === "Enter") {
      event.preventDefault()
      setSelection(id, false)
      callbacks.onEnterRequest?.(id)
    }
  }, { signal })
  labelLayer.addEventListener("pointerover", event => { setHover(labelId(event.target)); }, { signal })
  labelLayer.addEventListener("pointerout", event => { setHover(labelId(event.relatedTarget)); }, { signal })
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { resize(); }) : undefined
  resizeObserver?.observe(mount)
  window.addEventListener("resize", () => { resize(); }, { signal })
  resize()
  applyCamera()
  setSelection(selectedId, false, false)
  applyMode(mode)
  animationFrame = requestAnimationFrame(animate)

  function getCamera(): OceanCameraState {
    applyCamera()
    return { position: camera.position.toArray(), target: target.toArray(), zoom: camera.zoom }
  }

  function emitCamera() {
    callbacks.onCameraChange?.(getCamera())
  }

  function setPaused(value: boolean) {
    if (paused === value || disposed) return
    paused = value
    if (value) {
      cancelAnimationFrame(animationFrame)
      cancelFocusTransition()
      setHover(undefined)
    } else animationFrame = requestAnimationFrame(animate)
  }

  return {
    updateProjection(nextProjection: DisplayProjection) {
      if (projection === nextProjection) return
      const previousSelection = selectedId
      setHover(undefined)
      updateLayers(nextProjection)
      setSelection(previousSelection && sourceObjects.has(previousSelection) ? previousSelection : undefined, false, false)
      applyMode(mode)
      resize()
    },
    setMode: applyMode,
    setSelection,
    focus,
    getCamera,
    setCamera(state: OceanCameraState) {
      cancelFocusTransition()
      target.fromArray(state.target)
      const offset = new THREE.Vector3().fromArray(state.position).sub(target)
      distance = Math.max(0.1, offset.length())
      yaw = Math.atan2(offset.x, offset.z)
      pitch = Math.asin(THREE.MathUtils.clamp(offset.y / distance, -1, 1))
      camera.zoom = state.zoom
      camera.updateProjectionMatrix()
      userZoomed = true
      applyCamera()
    },
    setHover,
    setEventSeq(seq: number | undefined) {
      replayEvent = seq
      applyEventVisibility()
    },
    setLowMotion(value: boolean) { lowMotion = options.reducedMotion || value; },
    setAutoOrbit(value: boolean) { autoOrbit = value; },
    setVisualSettings(settings: OceanVisualSettings) {
      visualSettings = settings
      applyParticleOpacity()
    },
    setPaused,
    resize,
    getCoreProjection() {
      const screen = corePosition.clone().project(camera)
      return { x: (screen.x + 1) * width / 2, y: (1 - screen.y) * height / 2, visible: Math.abs(screen.z) < 1 }
    },
    getDiagnostics() {
      return { profile: { ...renderProfile, maxPixelRatio: renderer.getPixelRatio() }, renderer: { ...renderer.info.render }, memory: { ...renderer.info.memory } }
    },
    reset() {
      yaw = 0.25
      pitch = 0.2
      distance = defaultDistance
      userZoomed = false
      camera.zoom = 1
      cancelFocusTransition()
      target.copy(corePosition)
      resize()
      setHover(undefined)
      emitCamera()
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(animationFrame)
      listenerOwner.abort()
      resizeObserver?.disconnect()
      res.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
