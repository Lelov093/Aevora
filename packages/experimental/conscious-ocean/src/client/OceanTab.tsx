/** Aevora's Session-scoped Temp-pre viewport and review controls. */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ActivationTraceStatus, CognitiveWorldSnapshot } from '../types.ts'
import { CognitiveSourceId } from '../types.ts'
import { decisionSubjects, type OceanSceneProjection } from '../scene-projection.ts'
import type { ConsciousOceanClientEventWindow } from './scene-source.ts'
import { buildDisplayProjection } from './display-projection.ts'
import { buildDrilldownProjection, buildRecursiveIndex, type OceanDescriptor } from './recursive-view.ts'
import { createThreeWebGL2RendererFactory, isWorkspaceRenderer, type WorkspaceRenderer } from './scene/renderer-factory.ts'
import type { OceanCameraState, OceanRendererFactory, OceanRendererFailure, OceanRendererHandle, OceanRendererSnapshot, OceanSceneMode } from './renderer.ts'
import { AreaDetails, SceneNavigation, navigationTitles } from './SceneNavigation.tsx'
import { navigationAreas, type NavigationArea } from './scene-navigation.ts'
import { type ConsciousOceanKey } from './locales.ts'
import { SessionId, type SessionSeq } from '@deepseek-ai/dsh-session/types'
import { RequestCards, readSentSnapshot, requestStamp, type InspectorRoute, type Message, type RequestRow } from './RequestCards.tsx'
import { readReplayPosition, saveReplayPosition } from './replay-position.ts'
import { stepFeedback } from './step-feedback.ts'
import { attachedFragmentText, requestTimeline, sceneThroughStep, type PackingStep } from './request-timeline.ts'
import { useRequestNavigation, type Cursor } from './use-request-navigation.ts'
import { InspectorBreadcrumbs, readingTrail, sameReadingPage } from './InspectorBreadcrumbs.tsx'
import { SourceReferences } from './SourceReferences.tsx'
import { RecallExplanation, type RecallReview } from './RecallExplanation.tsx'
import { ObjectInspector } from './ObjectInspector.tsx'
import { ReplayControls } from './ReplayControls.tsx'
import { ReplayPositionCard } from './ReplayPositionCard.tsx'
import { CanvasNavigation } from './CanvasNavigation.tsx'
import { PackingCanvasGuide } from './PackingJourney.tsx'
import { PackingCandidateDetails, PackingContributionDetails, PackingStage } from './PackingInspector.tsx'
import { projectPackingJourney, type PackingCandidate, type PackingContribution } from './packing-journey.ts'
import { activationStatus, canEnter, evidenceKeys, sceneIncludesObject, sourceStates } from './object-presentation.ts'
import css from './OceanTab.module.css'

/** Read faces bound to the Session selected by the right Sidebar. */
export interface ConsciousOceanInjected {
  readonly rendererFactory?: OceanRendererFactory
  readonly sessionKey?: string
  readonly loadHistory?: () => Promise<void>
  readonly review?: RecallReview
  readonly scene?: OceanSceneProjection
  readonly hooks: {
    readonly scene: HostObservable<OceanSceneProjection | undefined>
    readonly world: HostObservable<CognitiveWorldSnapshot | undefined>
    readonly eventWindow: HostObservable<ConsciousOceanClientEventWindow | undefined>
  }
}

/** Props for the registered Conscious Ocean slot. */
export type ConsciousOceanProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'consciousOcean'> & InjectFace<ConsciousOceanInjected>

type Translate = ConsciousOceanProps['t']
const factoryDefault = createThreeWebGL2RendererFactory()
const defaultCamera: OceanCameraState = { position: [1.794, 1.47, 7.027], target: [0, 0, 0], zoom: 1 }
const defaultSettings = { particleDensity: 1, motionIntensity: 1 }
const modes: readonly OceanSceneMode[] = ['galaxy', 'trace', 'context', 'replay']
const objectKeys: Record<OceanDescriptor['kind'], ConsciousOceanKey> = {
  'aggregation-core': 'aggregationCore', region: 'region', neighborhood: 'neighborhood', source: 'source',
  projection: 'projection', fragment: 'fragment', packet: 'sourcePacket',
}

interface ParentView {
  enteredId: string
  camera: OceanCameraState | undefined
  selection: string | undefined
}
type ReplayReturn = 'step' | 'request'
interface WorkspaceProps {
  sessionKey: string | undefined
  loadHistory: (() => Promise<void>) | undefined
  review: RecallReview | undefined
  t: Translate
  scene: OceanSceneProjection | undefined
  world: CognitiveWorldSnapshot | undefined
  eventWindow: ConsciousOceanClientEventWindow | undefined
  evidence: 'complete' | 'partial' | 'unavailable' | undefined
  traceStatus: ActivationTraceStatus | null | undefined
  visible: boolean
  fullscreen: boolean
  factory: OceanRendererFactory
}

/**
 * @param props - Localized slot and Session bindings supplied by the client plugin.
 * @returns One workspace per visible Session tab occurrence.
 */
export function OceanTab(props: ConsciousOceanProps): ReactNode {
  const scene = props.useScene(value => value)
  const world = props.useWorld(value => value)
  const eventWindow = props.useEventWindow(value => value)
  const session = props.useProjection('consciousOcean/session')
  const { tab, sidebar } = props.useTabInfo()
  return <OceanWorkspace key={props.sessionKey} sessionKey={props.sessionKey} loadHistory={props.loadHistory} review={props.review} t={props.t} scene={props.scene ?? scene} world={world} eventWindow={eventWindow}
    evidence={session?.activationEvidence} traceStatus={session?.latestTraceStatus} visible={tab.visible}
    fullscreen={sidebar.fullscreen} factory={props.rendererFactory ?? factoryDefault} />
}

function modeKey(event: KeyboardEvent<HTMLButtonElement>, mode: OceanSceneMode, choose: (next: OceanSceneMode) => void) {
  const tabList = event.currentTarget.parentElement
  const index = modes.indexOf(mode)
  const next = event.key === 'ArrowRight' ? (index + 1) % modes.length
    : event.key === 'ArrowLeft' ? (index + modes.length - 1) % modes.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : undefined
  if (next === undefined) return
  const value = modes[next]
  if (value === undefined) return
  event.preventDefault()
  choose(value)
  tabList?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
}

function singleInputFragment(input: Message | undefined) {
  const source = input?.source
  const ids = source?.kind === 'conscious-ocean-context' ? Reflect.get(source,'fragmentIds') : undefined
  if (Array.isArray(ids) && ids.length === 1 && typeof ids[0] === 'string') return ids[0]
}

function OceanWorkspace({ t, scene: latest, sessionKey, loadHistory, review, world, eventWindow, visible, fullscreen, factory, evidence, traceStatus }: WorkspaceProps) {
  const uid = useId()
  const mount = useRef<HTMLDivElement>(null)
  const labels = useRef<HTMLDivElement>(null)
  const directory = useRef<HTMLElement>(null)
  const inspector = useRef<HTMLElement>(null)
  const readingBody = useRef<HTMLDivElement>(null)
  const inspectorToggle = useRef<HTMLButtonElement>(null)
  const focusAfterCollapse = useRef(false)
  const [renderer, setRenderer] = useState<OceanRendererHandle>()
  const [snapshot, setSnapshot] = useState<OceanRendererSnapshot>()
  const [failure, setFailure] = useState<OceanRendererFailure>()
  const [diagnostics, setDiagnostics] = useState<ReturnType<WorkspaceRenderer['diagnostics']>>()
  const [saved] = useState(() => readReplayPosition(sessionKey))
  const [mode, setMode] = useState<OceanSceneMode>(saved?.mode ?? 'galaxy')
  const [selection, setSelection] = useState<string | undefined>(saved?.selection)
  const [cursor, setCursor] = useState<Cursor | undefined>(saved?.cursor)
  const [path, setPath] = useState<ParentView[]>([])
  const [twoD, setTwoD] = useState(false)
  const [showObjectLabels, setShowObjectLabels] = useState(true)
  const [lowMotion, setLowMotion] = useState(false)
  const [orbit, setOrbit] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [railOpen, setRailOpen] = useState(false)
  const [inspectOpen, setInspectOpen] = useState<boolean | undefined>(saved ? true : undefined)
  const [sentDisclosures, setSentDisclosures] = useState<{seq:SessionSeq; open:ReadonlySet<string>}>()
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  const [documentVisible, setDocumentVisible] = useState(() => document.visibilityState !== 'hidden')
  const focusStep = useRef<PackingStep>()
  const requestedView = useRef<{ camera?: OceanCameraState; focus?: string }>()

  const [page, setPage] = useState<InspectorRoute>(saved?.page ?? {kind:'object'})
  const [pinned, setPinned] = useState<SessionSeq | undefined>(saved?.pinned)
  useEffect(() => {
    if (sessionKey) saveReplayPosition(sessionKey, {mode, page, pinned, cursor, selection})
  }, [sessionKey, mode, page, pinned, cursor, selection])
  const readingHistory = useRef<{ page: InspectorRoute; pinned: typeof pinned; selection: typeof selection; mode: typeof mode; path: typeof path; cursor: typeof cursor; scroll: number; focus: number; camera: OceanCameraState | undefined; readingOnly: boolean; replayReturn: ReplayReturn | undefined }[]>([])
  const restore = useRef<{scroll:number;focus:number}>()
  const request = useRequestNavigation({latest,eventWindow,sessionKey,pinned,cursor,page,selection,loadHistory})
  const {rows,row,timeline,liveScene,mismatched,durable,events,point,current,shownEvent,visibleDecisions,call,messages,cutoff,uses,inputState,visibleInputs,hasTools,fixedOnly}=request
  const sent = useMemo(()=>readSentSnapshot(call),[call])
  const journey = useMemo(()=>row && timeline
    ? projectPackingJourney(events,point,row.startSeq??timeline.trace.sessionWatermark,sent)
    : undefined,[row,timeline,events,point,sent])
  const pathByMessage = useMemo(()=>new Map(journey && [...journey.contributions.values()]
    .flatMap(contribution=>contribution.positions.map(position=>[position,contribution] as const))),[journey])
  const candidateAliases = useMemo(()=>{
    const ids=new Set(timeline ? events.flatMap(step=>step.eventSeq<=(shownEvent??-1) && step.activation ? decisionSubjects(step.activation) : []) : [])
    return new Map([...ids].map((id,i)=>[String(id),t('packingCandidate',{n:i+1})]))
  },[events,shownEvent,t,timeline])
  const preparing = row?.evidence==='packing'
  const coreAction = row && t(preparing?'openPreparedContent':'expandRequestCore')
  const historyComplete = eventWindow?.hasMore===false
  const prepared = useMemo(() => page.kind==='sent' && preparing
    ? events.filter(event=>event.eventSeq<=(shownEvent??-1))
      .flatMap(event=>event.attached?.map(id=>attachedFragmentText(durable,event,id,historyComplete) ?? {}) ?? [])
    : undefined,[durable,events,historyComplete,page.kind,preparing,shownEvent])
  const scene = useMemo(() => world && timeline && point ? sceneThroughStep(world,timeline,point.eventSeq) : liveScene,
    [world,timeline,point,liveScene])
  const replaying = !!timeline && (pinned !== undefined || cursor !== undefined)
  const full = useMemo(() => {
    if (!scene || (world && world.worldVersion !== scene.worldVersion)) return undefined
    const view = buildDisplayProjection(scene, world, t, replaying, coreAction)
    if (candidateAliases.size) {
      view.sources=view.sources.map(source=>{
        const label=candidateAliases.get(source.id)
        return label && source.label===source.id ? {...source,label} : source
      })
    }
    if (point?.traceId === view.traceId) view.feedback = stepFeedback(point,view)
    return view
  }, [scene, world, t, point, replaying, coreAction,candidateAliases])
  const feedback = full?.feedback
  const areas = useMemo(()=>navigationAreas(world,full,visibleInputs,hasTools,t),[world,full,visibleInputs,hasTools,t])
  const previous = readingHistory.current.at(-1)
  const selectionPage = previous && (page.kind==='stage' && previous.readingOnly || page.kind==='sent-message') ? previous.page : page
  const candidate = selectionPage.kind==='packing-candidate' ? journey?.candidates.find(item=>item.id===selectionPage.candidate) : undefined
  const contribution = selectionPage.kind==='packing-contribution' ? journey?.contributions.get(selectionPage.contribution) : undefined
  const contributionFragments = useMemo(()=>page.kind==='packing-contribution'
    ? contribution?.attachments?.flatMap(step=>step.attached?.map(id=>attachedFragmentText(durable,step,id,historyComplete) ?? {}) ?? []) ?? []
    : [],[page.kind,contribution,durable,historyComplete])
  const selectedInput = 'index' in selectionPage && visibleInputs?.[selectionPage.index] ? selectionPage.index : undefined
  const selectedArea = page.kind==='area' ? areas.find(a=>a.key===page.key) : undefined
  const trail = readingTrail(page,t,page.kind === 'source' || page.kind === 'invocation' ? visibleInputs?.[page.index]?.sources?.[page.source] : undefined,selectedArea?.label,mode==='trace')
  const index = useMemo(() => full ? buildRecursiveIndex(full) : undefined, [full])
  const invalidDepth = path.findIndex(frame => !index?.descriptors.has(frame.enteredId))
  const validDepth = invalidDepth < 0 ? path.length : invalidDepth
  const viewRoot = path[validDepth - 1]?.enteredId
  const projection = useMemo(() => full && index && viewRoot ? buildDrilldownProjection(full, index, viewRoot) : full, [full, index, viewRoot])
  const localIndex = useMemo(() => projection ? buildRecursiveIndex(projection) : undefined, [projection])
  const selectedMessage = selectedInput === undefined ? undefined : visibleInputs?.[selectedInput]
  const readingSource = selectionPage.kind === 'source' || selectionPage.kind === 'invocation' ? selectedMessage?.sources?.[selectionPage.source] : undefined
  const inputTarget = selectionPage.kind === 'input' ? singleInputFragment(selectedMessage)
    : readingSource?.status !== 'withheld' ? readingSource?.id : undefined
  const selectedId = 'index' in selectionPage ? inputTarget : selection
  const selectedObject = selectedId === undefined ? undefined : index?.descriptors.get(selectedId)
  const record = selection === undefined ? localIndex?.descriptors.get(viewRoot ?? localIndex.rootId) : index?.descriptors.get(selection)
  const inspectorEvent = mode === 'trace' || mode === 'replay' ? point?.activation : undefined
  const submissionConfirmed = useMemo(() => scene?.manifest?.status === 'submitted'
    || events.some(e => (e.submitted !== undefined || e.activation?.stage === 'activation.submitted') && e.eventSeq <= (shownEvent ?? -1)),
  [scene?.manifest?.status, events, shownEvent])
  const workspace = renderer && isWorkspaceRenderer(renderer) ? renderer : undefined
  const fallback = snapshot?.capabilities.backend === '2d-fallback' || snapshot?.capabilities.backend === 'unavailable'
  const showList = twoD || fallback
  const canvasSelection = selectedObject && localIndex?.descriptors.has(selectedObject.id) &&
    sceneIncludesObject(selectedObject,mode,!!viewRoot,shownEvent,showList) ? selectedObject.id : undefined
  const presentationActive = visible && documentVisible
  const sceneOpen = presentationActive && !showList && projection !== undefined

  useEffect(() => {
    const update = () => { setDocumentVisible(document.visibilityState !== 'hidden') }
    document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update) }
  }, [])

  useEffect(() => {
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const update = () => { setReducedMotion(preference?.matches ?? false) }
    preference?.addEventListener('change', update)
    return () => { preference?.removeEventListener('change', update) }
  }, [])

  useEffect(() => {
    if (!mount.current || !labels.current) return
    const canvasHost = mount.current
    let active = true
    let owned: OceanRendererHandle | undefined
    let stop: (() => void) | undefined
    const options = {
      mount: canvasHost,
      labelLayer: labels.current,
      viewport: { width: canvasHost.clientWidth, height: canvasHost.clientHeight, devicePixelRatio: window.devicePixelRatio || 1 },
      reducedMotion,
      visualSettings: defaultSettings,
      initialCamera: defaultCamera,
      onObjectSelect(id: string | undefined) { if (active) pickRef.current(id) },
      onEnterRequest(id: string) { if (active) enterRef.current(id) },
      callbacks: {
        onSelect(id: string | undefined) { if (active && (!owned || !isWorkspaceRenderer(owned))) pickRef.current(id) },
        onHover() {},
        onCameraChange() {},
        onFailure(value: OceanRendererFailure) { if (active) setFailure(value) },
      },
    }
    setRenderer(undefined)
    setFailure(undefined)
    setSnapshot(undefined)
    const initialize = async () => {
      try {
        const handle = await factory.create(options)
        if (!active) {
          handle.dispose()
          return
        }
        owned = handle
        stop = handle.subscribe(() => { if (active) setSnapshot(handle.getSnapshot()) })
        setSnapshot(handle.getSnapshot())
        setRenderer(handle)
      } catch (error) {
        if (active) setFailure({ code: 'render-failed', detail: error instanceof Error ? error.message : String(error) })
      }
    }
    void initialize()
    return () => {
      active = false
      stop?.()
      owned?.dispose()
    }
  }, [factory, reducedMotion])

  useLayoutEffect(() => {
    workspace?.setTwoDimensional(twoD)
    if (!renderer || !scene || !projection) return
    if (workspace) workspace.setDisplayProjection(projection)
    else renderer.setScene(scene)
  }, [renderer, workspace, scene, projection, twoD])

  useLayoutEffect(() => {
    renderer?.setMode(mode)
    renderer?.setReplayEvent(mode === 'replay' ? shownEvent : undefined)
    workspace?.selectObject(canvasSelection, false)
    if (!renderer || !projection) return
    const request = requestedView.current
    requestedView.current = undefined
    if (request?.camera) renderer.setCamera(request.camera)
    if (request?.focus) focusInViewport(request.focus)
    if (focusStep.current && focusStep.current === point) {
      const target = projection.feedback?.targets[0]
      if (target && !request?.camera && !showList) workspace?.focus(CognitiveSourceId(target))
      focusStep.current = undefined
    }
  }, [renderer, workspace, projection, point, mode, shownEvent, canvasSelection, showList])

  useLayoutEffect(() => {
    workspace?.setLowMotion(lowMotion || reducedMotion)
    workspace?.setAutoOrbit(orbit && !lowMotion && !reducedMotion)
    renderer?.setPaused(!sceneOpen)
  }, [renderer, workspace, lowMotion, reducedMotion, orbit, sceneOpen])

  useEffect(() => {
    if (!workspace || !sceneOpen) { setDiagnostics(undefined); return }
    const sample = () => { setDiagnostics(workspace.diagnostics()) }
    sample()
    const timer = window.setInterval(sample, 1000)
    return () => { window.clearInterval(timer) }
  }, [workspace, sceneOpen])

  useEffect(() => {
    if (invalidDepth >= 0 && full) setPath(previous => previous.slice(0, invalidDepth))
  }, [invalidDepth, full])

  useLayoutEffect(() => {
    const nav = directory.current?.querySelector<HTMLElement>('[data-directory-list]')
    const active = railOpen && nav?.querySelector('button[aria-current="true"]')
    if (!nav || !active) return
    const viewport = nav.getBoundingClientRect(), item = active.getBoundingClientRect()
    if (item.top < viewport.top) nav.scrollTop += item.top - viewport.top
    else if (item.bottom > viewport.bottom) nav.scrollTop += item.bottom - viewport.bottom
  }, [railOpen, mode])

  function backTo(depth: number) {
    const frame = path[depth]
    if (!frame) return
    requestedView.current = frame.camera ? { camera: frame.camera } : {}
    setPath(path.slice(0, depth))
    setSelection(frame.selection)
  }

  function enter(id: string) {
    if (id === full?.aggregationCore.id && sessionKey) {
      if (row) openRequestContent()
      else openCurrentRequest()
      setSelection(id)
      return
    }
    if (id === viewRoot) return
    const existing = path.findIndex(frame => frame.enteredId === id)
    if (existing >= 0 && existing < validDepth - 1) { backTo(existing + 1); return }
    const inView = localIndex?.descriptors.get(id)
    const next = inView ?? index?.descriptors.get(id)
    if (!canEnter(next) || !index?.descriptors.has(id)) return
    if (id === index.descriptors.get(viewRoot ?? '')?.parentId) {
      backTo(validDepth - 1)
      return
    }
    if (page.kind !== 'object') go({kind:'object'})
    else setInspectOpen(true)
    requestedView.current = { focus: id }
    setPath(previous => {
      if (previous.some(frame => frame.enteredId === id)) return previous
      return [...(inView ? previous.slice(0, validDepth) : []), {
        enteredId: id, camera: workspace?.camera() ?? renderer?.getSnapshot().camera, selection,
      }]
    })
    setSelection(id)
    setPlaying(false)
    setRailOpen(false)
  }

  const enterRef = useRef(enter)
  useLayoutEffect(() => { enterRef.current = enter })

  function rememberPosition(readingOnly = false, replayReturn?: ReplayReturn, returnPage = page) {
    const buttons = returnPage === page ? Array.from(inspector.current?.querySelectorAll('button') ?? []) : []
    const scroll = returnPage === page ? readingBody.current?.scrollTop ?? 0 : 0
    readingHistory.current.push({page:returnPage,pinned,selection,mode,path,cursor,camera:workspace?.camera(),readingOnly,replayReturn,
      scroll,focus:buttons.indexOf(document.activeElement as HTMLButtonElement)})
  }

  function showInspector() {
    setInspectOpen(true)
    setRailOpen(false)
  }

  function closeInspector() {
    focusAfterCollapse.current = true
    setInspectOpen(false)
  }

  function go(next: InspectorRoute, replace = false, replayReturn?: ReplayReturn) {
    if (!replace && (replayReturn || !sameReadingPage(page,next))) rememberPosition(false,replayReturn)
    if ('index' in next && row && pinned === undefined) setPinned(row.seq)
    if (next.kind === 'input') setSelection(singleInputFragment(visibleInputs?.[next.index]))
    if (next.kind === 'source') {
      const source = visibleInputs?.[next.index]?.sources?.[next.source]
      setSelection(source && source.status !== 'withheld' && index?.descriptors.has(source.id) ? source.id : undefined)
    }
    setPage(next)
    setPlaying(false)
    showInspector()
  }
  function back() {
    const entry = readingHistory.current.pop()
    if (!entry) {
      if (page.kind === 'invocation') setPage({kind:'source',index:page.index,source:page.source})
      else if (page.kind === 'source') setPage({kind:'input',index:page.index})
      else if (page.kind === 'input') setPage({kind:'inputs',offset:Math.floor(page.index / 8) * 8})
      else if (page.kind === 'stage') setPage({kind:'steps'})
      else if (page.kind==='packing-candidate' || page.kind==='packing-contribution') setPage({kind:'stage'})
      else if (page.kind==='sent-message') setPage({kind:'sent'})
      else if (page.kind === 'summary') setPage({kind:'catalogue'})
      else if (page.kind === 'object' && row) openRequestContent(true)
      else if (page.kind === 'area') setPage(page.sourceId ? {kind:'area',key:page.key} : {kind:'object'})
      else if (page.kind === 'catalogue') setPage({kind:'object'})
      else setPage({kind:'summary'})
      return
    }
    restore.current = entry
    setPage(entry.page)
    if (entry.readingOnly) return
    if (entry.camera) {
      if (entry.cursor !== cursor || entry.pinned !== pinned || entry.path !== path) requestedView.current = {camera:entry.camera}
      renderer?.setCamera(entry.camera)
    }
    setSelection(entry.selection)
    setPath(entry.path)
    if (entry.replayReturn) setCursor(entry.cursor)
    if (entry.replayReturn === 'request') {
      setPinned(entry.pinned)
      setMode(entry.mode)
    }
    setPlaying(false)
  }
  function restoreAncestor(i: number) {
    const target = trail[i]?.route
    if (!target) return
    const history = readingHistory.current
    // A request switch is a return point of its own. Search only this visit's frames.
    while (history.length) {
      const entry = history.at(-1)!
      if (entry.pinned !== pinned) break
      if (sameReadingPage(entry.page,target)) { back(); return }
      if (entry.readingOnly) break
      if (trail.slice(0,i).some(c=>sameReadingPage(entry.page,c.route))) break
      history.pop()
    }
    go(target,true)
  }
  function pick(id: string | undefined) {
    if (id === undefined) return
    if (row && id === full?.aggregationCore.id) {
      openRequestContent()
      setSelection(id)
      return
    }
    if (mode==='trace'||mode==='replay') {
      const item=journey?.candidates.find(value=>value.id===id)
      if (item && candidateSource(item)) { openCandidate(item); return }
      const recall=journey?.contributions.get('recall')
      if (recall?.attachments?.some(step=>step.attached?.includes(id))) { openContribution(recall,id); return }
    }
    if (page.kind !== 'object') go({kind:'object'})
    else {
      showInspector()
      if (id !== selection && page.referencesOpen) setPage({kind:'object'})
    }
    setSelection(id)
  }
  const pickRef=useRef(pick)
  useLayoutEffect(()=>{pickRef.current=pick})
  function chooseRequest(r: RequestRow, index?: number) {
    let replace = false
    if (index !== undefined && (page.kind === 'source' || page.kind === 'object') && page.referencesOpen) {
      const history = readingHistory.current
      const visit = history.findLastIndex(entry => entry.pinned === r.seq && entry.page.kind === 'input' && entry.page.index === index)
      if (visit >= 0) { history.length = visit + 1; back(); return }
      if (page.kind === 'source' && r.seq === row?.seq) {
        // Sibling inputs in one request share a reading level.
        while (history.at(-1)?.pinned === pinned && history.at(-1)?.page.kind === 'input') history.pop()
        replace = true
      }
    }
    go(index === undefined ? {kind:r.evidence==='owner-record'?'summary':'sent'} : {kind:'input',index},replace,'request')
    setPinned(r.seq)
    setPath([])
    setSelection(undefined)
    if (mode==='replay' && index===undefined) {
      const last=requestTimeline(durable,r.traceId,r.evidence==='submission'?r.seq:undefined)?.steps.at(-1)
      setCursor(last && {traceId:last.traceId,eventSeq:last.eventSeq})
    } else if (r.seq !== row?.seq || index === undefined) setCursor(undefined)
    if (index!==undefined) setMode('context')
  }
  function locate(id: string) {
    if (!index?.descriptors.has(id)) return
    pick(id)
    focusCanvasObject(id,showList && selectedId!==id)
  }
  function resetCamera() {
    if (workspace) workspace.reset()
    else renderer?.setCamera(defaultCamera)
    if (viewRoot) focusInViewport(viewRoot)
  }

  function chooseMode(next: OceanSceneMode) {
    if (next===mode) return
    setMode(next)
    setPlaying(false)
    if (next==='replay' && point && !cursor) {
      if (row) setPinned(row.seq)
      setCursor({traceId:point.traceId,eventSeq:point.eventSeq})
    }
  }

  function openArea(area:NavigationArea) {
    go({kind:'area',key:area.key})
    const region = area.regions.length===1 ? area.regions[0] : undefined
    setSelection(region && index?.descriptors.has(region.id) ? region.id : undefined)
  }

  function openSource(id:string) {
    if (index?.descriptors.has(id)) {locate(id); return}
    const area=areas.find(a=>a.sources.some(s=>s.id===id))
    if (area) go({kind:'area',key:area.key,sourceId:id})
  }

  function openInput(i:number, source?:number) {
    if (!visibleInputs?.[i]) return
    if (source===undefined && page.kind==='input' && page.index===i) { setInspectOpen(true); setRailOpen(false); return }
    if (source===undefined && (page.kind==='source' || page.kind==='invocation') && page.index===i) {
      restoreAncestor(trail.findIndex(c=>c.route.kind==='input'))
      return
    }
    if (source!==undefined) {go({kind:'source',index:i,source}); return}
    go({kind:'input',index:i})
  }

  function openCurrentRequest() {
    const next = row ? 'summary' : 'steps'
    if (page.kind !== next) go({kind:next})
    else showInspector()
  }

  function openRequestContent(replace = false) {
    if (!row) return
    if (page.kind === 'sent') { showInspector(); return }
    go({kind:'sent'},replace,pinned===undefined ? 'request' : undefined)
    if (pinned===undefined) setPinned(row.seq)
  }

  function candidateSource(item: PackingCandidate) {
    const record=index?.descriptors.get(item.id)
    return item.state!=='denied' && record?.kind==='source' ? record : undefined
  }

  function candidateName(item: PackingCandidate) {
    const label=candidateSource(item)?.item.label
    return label!==t('packingCandidate',{n:item.ordinal}) && label!==item.id ? label : undefined
  }

  function openCandidate(item: PackingCandidate) {
    go({kind:'packing-candidate',candidate:item.id},page.kind==='packing-candidate')
    setSelection(candidateSource(item) ? item.id : undefined)
  }

  function openContribution(item: PackingContribution, fragmentId?: string) {
    go({kind:'packing-contribution',contribution:item.kind},page.kind==='packing-contribution')
    const fragment=fragmentId ?? item.attachments?.at(-1)?.attached?.[0]
    setSelection(fragment && index?.descriptors.has(fragment) ? fragment : full?.aggregationCore.id)
  }

  function openSentMessage(position: number) {
    if (!sent?.messages[position] || !row) return
    if (page.kind==='sent-message' && page.position===position) { showInspector(); return }
    if (previous?.page.kind==='sent-message' && previous.page.position===position && previous.pinned===pinned) {
      back()
      return
    }
    go({kind:'sent-message',position},false,pinned===undefined?'request':'step')
    if (pinned===undefined) setPinned(row.seq)
  }

  function openMessagePath(position: number) {
    const path=pathByMessage.get(position)
    if (!path) return
    if (page.kind==='sent-message' && previous && (candidate?.sentPositions.includes(position) || contribution?.kind===path.kind)) {
      back()
      return
    }
    openContribution(path)
  }

  function openContributionRequest(item: PackingContribution) {
    if (item.tools && row) setSentDisclosures(previous=>({seq:row.seq,
      open:new Set([...(previous?.seq===row.seq ? previous.open : []),'tools'])}))
    openRequestContent()
  }

  function focusInViewport(id: string) {
    if (showList) {
      const button = Array.from(mount.current?.parentElement?.querySelectorAll<HTMLButtonElement>('[data-ocean-object-list] [data-object-id]') ?? [])
        .find(el=>el.dataset.objectId===id)
      button?.focus()
    } else renderer?.focus(CognitiveSourceId(id))
  }

  function targetView(object: OceanDescriptor) {
    if (localIndex?.descriptors.has(object.id) && sceneIncludesObject(object,mode,!!viewRoot,shownEvent,showList)) return {mode, root:viewRoot}
    if (object.kind === 'packet' && !showList) {
      const parent = index?.descriptors.get(object.parentId ?? '')
      return canEnter(parent) ? {mode, root:parent.id} : undefined
    }
    const targetMode = sceneIncludesObject(object,mode,false,shownEvent,showList) ? mode : object.kind==='projection' ? 'trace' : 'context'
    if (sceneIncludesObject(object,targetMode,false,shownEvent,showList)) return {mode:targetMode, root:undefined}
  }

  function focusCanvasObject(id: string, afterSelection = false) {
    const object = index?.descriptors.get(id)
    const target = object && targetView(object)
    if (!target) return
    if (target.mode === mode && target.root === viewRoot) {
      if (afterSelection) requestedView.current = {focus:id}
      else focusInViewport(id)
      return
    }
    requestedView.current = {focus:id}
    setMode(target.mode)
    setPlaying(false)
    if (target.root === viewRoot) return
    const ancestor = path.findIndex(frame=>frame.enteredId===target.root)
    if (ancestor >= 0) setPath(path.slice(0,ancestor+1))
    else if (target.root) setPath([{
      enteredId:target.root, camera:workspace?.camera() ?? renderer?.getSnapshot().camera, selection,
    }])
    else setPath([])
  }

  function openStepEvidence() {
    if (page.kind !== 'stage') {
      rememberPosition(true)
      setPage({kind:'stage'})
    } else inspector.current?.querySelector<HTMLElement>('h3')?.focus({preventScroll:true})
    setInspectOpen(true)
    setRailOpen(false)
  }

  function selectEvent(event: PackingStep, keepReading = false) {
    if (event === point) { if (!keepReading) openStepEvidence(); return }
    focusStep.current = event
    if (keepReading) {
      if (page.kind === 'sent' || page.kind === 'sent-message') {
        const origin = readingHistory.current.at(-1)
        if (!origin) rememberPosition(false,'step',{kind:'stage'})
        else if (origin.replayReturn !== 'request') {
          origin.cursor = cursor
          origin.replayReturn = 'step'
        }
      }
      setPlaying(false)
    } else go({kind:'stage'},page.kind==='stage','step')
    if (row && pinned === undefined) setPinned(row.seq)
    setCursor({ traceId: event.traceId, eventSeq: event.eventSeq })
    if (path.length) setPath([])
  }

  const statusKey = timeline && point ? activationStatus[point.status] : mismatched || pinned !== undefined || traceStatus == null ? 'statusUnknown' : activationStatus[traceStatus]
  const windowKey = eventWindow === undefined ? 'statusUnknown' : eventWindow.hasMore ? 'evidencePartial' : 'evidenceComplete'
  const loadKey = eventWindow === undefined || eventWindow.hasMore ? 'loading' : 'noTrace'
  const detailTier = diagnostics?.profile.tier
  const frameCount = diagnostics?.renderer.frame
  const emptyModeText = mode === 'context' && projection?.contextFragments.length === 0 && inputState!=='ready' ? t(inputState==='before'?'beforeDispatch':'contextEmpty')
    : events?.length === 0 && mode === 'replay' ? t('replayEmpty')
      : events?.length === 0 && mode === 'trace' ? t('traceEmpty') : undefined
  const list = useMemo(() => [...(localIndex?.descriptors.values() ?? [])].filter(item => {
    if (!projection?.recursiveView && mode==='context' && !projection?.feedback?.targets.includes(item.id) && item.id!==canvasSelection &&
      item.kind!=='aggregation-core' && item.kind!=='fragment') return false
    return sceneIncludesObject(item,mode,!!projection?.recursiveView,shownEvent,true)
  }), [localIndex, mode, projection, canvasSelection, shownEvent])
  const readingIndex = 'index' in page ? page.index : page.kind === 'inputs' ? page.offset : page.kind==='sent-message' ? page.position : undefined
  const readingSourceKey = 'source' in page ? page.source : page.kind === 'area' ? page.sourceId : page.kind==='packing-candidate'
    ? page.candidate : page.kind==='packing-contribution' ? page.contribution : undefined
  const readingViewKey = [page.kind, readingIndex, readingSourceKey, page.kind==='object'?record?.id:selectedArea?.key, row?.startSeq??row?.seq].join('/')
  useLayoutEffect(() => {
    const panel=inspector.current
    if (!panel) return
    const entry=restore.current; restore.current=undefined
    if (entry && entry.focus >= 0) panel.querySelectorAll('button')[entry.focus]?.focus({preventScroll:true})
    else if (page.kind!=='object' && !document.activeElement?.matches('[role="tab"]')) readingBody.current?.querySelector<HTMLElement>('h3')?.focus({preventScroll:true})
    if (readingBody.current) readingBody.current.scrollTop=entry?.scroll ?? 0
  }, [readingViewKey,page.kind,pinned])
  useLayoutEffect(() => {
    if (inspectOpen===false && focusAfterCollapse.current) {
      focusAfterCollapse.current = false
      inspectorToggle.current?.focus()
    } else if (inspectOpen && document.activeElement===inspectorToggle.current) {
      inspector.current?.querySelector<HTMLButtonElement>('[data-close-inspector]')?.focus()
    }
  }, [inspectOpen])
  const sceneName=(id:string)=>index?.descriptors.get(id)?.item.label
  const backLabel = page.kind === 'source' && (!previous || (previous.page.kind === 'input' && previous.page.index === page.index && previous.pinned === pinned))
    ? t('returnInput',{n:page.index+1}) : page.kind === 'stage' && previous?.readingOnly ? t('returnToReading') : t('inspectBack')
  const returnsToReplay = (page.kind==='sent-message' && previous?.replayReturn) || (page.kind==='sent' && previous?.replayReturn==='step')
  const namedBack = returnsToReplay ? t('packingReturnStep')
    : previous?.page.kind==='sent' || (page.kind==='object' && !previous && row)
    ? t('backToReading',{label:t(preparing?'preparedContent':'requestContent')})
    : previous?.page.kind==='catalogue' ? t('backToReading',{label:t('requestList')}) : backLabel
  const references = (page.kind === 'source' || page.kind === 'object') && <SourceReferences
    key={page.kind === 'source' ? 'input-references/'+page.index+'/'+page.source : 'object-references/'+selection}
    open={!!page.referencesOpen} toggle={open=>setPage({...page,referencesOpen:open})}
    uses={uses} index={selectedInput} row={row} t={t} choose={chooseRequest}/>
  const sourceId = page.kind === 'source' && readingSource?.status !== 'withheld'
    && ['memory', 'recall', 'diary'].includes(readingSource?.kind ?? '') ? readingSource?.id
    : page.kind === 'area' ? selectedArea?.sources.find(s => s.id === page.sourceId)?.id
    : page.kind === 'packing-candidate' ? candidate?.id : page.kind !== 'object' ? undefined
    : record?.kind === 'source' ? record.id : record?.kind === 'projection' ? record.item.sourceId
    : record?.kind === 'fragment' && record.item.sourceRefs.length === 1 ? record.item.sourceRefs[0] : undefined
  const explanation = sessionKey && sourceId && (sourceId.startsWith('memory:') || sourceId.startsWith('diary:'))
    && <RecallExplanation key={JSON.stringify([sourceId, row?.seq, shownEvent])} t={t} session={SessionId(sessionKey)}
      id={CognitiveSourceId(sourceId)} request={request} world={world} complete={historyComplete} review={review}
      pause={() => setPlaying(false)} selection={page.kind === 'source'
        ? { index: page.index, ...(readingSource?.diary && { paragraph: readingSource.diary.paragraph }) }
        : record?.kind === 'fragment' ? { fragment: record.id } : {}} />
  const knownTarget = feedback?.label === 'recallKnown' ? full?.sources.find(s=>s.id===feedback.edge?.toId)?.origin : undefined
  const stepTargets = feedback?.targets.map(id=>{
    const item=journey?.candidates.find(value=>value.id===id)
    return item ? candidateName(item) ?? t('packingCandidate',{n:item.ordinal}) : sceneName(id)
  }).filter((label): label is string => !!label) ?? []
  const edgeLabels = feedback?.edge && [sceneName(feedback.edge.fromId), sceneName(feedback.edge.toId)]
  const canvasPath = path.slice(0,validDepth).flatMap(({enteredId})=>{
    const label = sceneName(enteredId)
    return label ? [{id:enteredId,label}] : []
  })
  const activeRequest = row && {seq:row.seq,label:requestStamp(t,row)}
  const directoryRequest = activeRequest && [row?.prompt?.preview,activeRequest.label].filter(Boolean).join(' · ')
  const reading = row && {label:t(preparing?'openPreparedContent':'openRequestContent'),active:page.kind==='sent',open:()=>openRequestContent()}
  const packing = journey && {journey,point,candidate,contribution,name:candidateName,chooseCandidate:openCandidate,chooseContribution:openContribution}
  const messagePaths = pathByMessage.size ? {has:(position:number)=>pathByMessage.has(position),open:openMessagePath} : undefined
  const sentSections = page.kind==='sent' && row ? {
    open:sentDisclosures?.seq===row.seq ? sentDisclosures.open : new Set<string>(),
    change:(key:string,open:boolean)=>setSentDisclosures(previous=>{
      const next=new Set(previous?.seq===row.seq ? previous.open : undefined)
      if (open) next.add(key)
      else next.delete(key)
      return {seq:row.seq,open:next}
    })
  } : undefined
  const selectedView = selectedObject && targetView(selectedObject)
  const locateLabel = selectedView && (selectedView.mode !== mode ? t('locateInScene',{scene:t(selectedView.mode)})
    : selectedView.root !== viewRoot ? t(selectedView.root ? 'locateInLocalView' : 'locateInOverview') : t('focusCurrent'))
  const selectedLabel = candidate ? {label:[t('packingCandidate',{n:candidate.ordinal}),candidateName(candidate)].filter(Boolean).join(' · '),locate:locateLabel}
    : selectedObject && {label:selectedObject.item.label,locate:locateLabel}
  const inspectorId = `${uid}-inspector`
  return <section className={css.surface} aria-label={t('tabTitle')} data-conscious-ocean-mode={mode}
    data-conscious-ocean-visual="temp-pre" data-fullscreen={fullscreen} data-conscious-ocean-trace={full?.traceId}
    data-conscious-ocean-renderer={snapshot?.capabilities.backend ?? 'pending'} data-conscious-ocean-failure={failure?.code}
    data-conscious-ocean-scene-version={snapshot?.sceneVersion ?? 0} data-event-window-revision={eventWindow?.revision}
    data-event-window-change={eventWindow?.change.kind} data-render-frame={frameCount} data-draw-calls={diagnostics?.renderer.calls}
    data-render-triangles={diagnostics?.renderer.triangles} data-render-geometries={diagnostics?.memory.geometries}
    data-render-textures={diagnostics?.memory.textures} data-render-lod={detailTier}>
    <header className={css.topbar}>
      <div className={css.brand}><strong>{t('brand')}</strong><span>{t('spaceSubtitle')}</span></div>
      <div className={css['mode-tabs']} role="tablist" aria-label={t('tabTitle')}>
        {modes.map(item => <button type="button" role="tab" key={item} id={`${uid}-${item}`} aria-selected={mode === item}
          aria-controls={`${uid}-scene`} tabIndex={mode === item ? 0 : -1} onClick={() => chooseMode(item)}
          onKeyDown={event => modeKey(event, item, chooseMode)}>{t(item)}</button>)}
      </div>
      <div className={css['top-actions']}>
        <span className={css['fixture-badge']}>{t('runtime')}</span>
        <button type="button" aria-pressed={showObjectLabels} aria-controls={`${uid}-labels`}
          onClick={() => setShowObjectLabels(value => !value)}>{t('showObjectLabels')}</button>
        <button type="button" aria-pressed={orbit && !lowMotion && !reducedMotion} disabled={reducedMotion} onClick={() => { setOrbit(!orbit || lowMotion); setLowMotion(false) }}>{t('orbit')}</button>
        <button type="button" aria-pressed={showList} disabled={fallback} onClick={() => setTwoD(value => !value)}>{t(fallback ? 'fallback' : 'check2d')}</button>
        <button type="button" disabled={!full} onClick={() => full && focusCanvasObject(full.aggregationCore.id)}>{t('backCore')}</button>
        <button type="button" aria-pressed={lowMotion || reducedMotion} disabled={reducedMotion} onClick={() => setLowMotion(value => !value)}>{t('lowMotion')}</button>
        <button type="button" disabled={showList || !full} onClick={resetCamera}>{t('resetView')}</button>
      </div>
    </header>
    <div className={css.workspace} data-inspector-open={inspectOpen}>
      <nav ref={directory} className={css.rail} aria-label={t(navigationTitles[mode])} data-expanded={railOpen} data-scene-nav={mode}>
        <SceneNavigation key={mode+'/'+(row?.startSeq??row?.seq??'')} mode={mode} t={t} areas={areas} worldLoaded={!!world || !!full}
          request={directoryRequest}
          choose={sessionKey ? ()=>go({kind:'catalogue'}) : undefined} reading={reading} packing={packing}
          messages={messages} inputs={inputState} fixedOnly={fixedOnly} events={mode==='trace' ? visibleDecisions : events} point={point}
          selected={selectionPage.kind === 'area' ? selectionPage.sourceId ?? selectionPage.key : canvasSelection} selectedInput={selectedInput}
          name={sceneName} area={openArea} enter={enter}
          source={openSource} input={openInput} step={selectEvent}/>
      </nav>
      <div className={css['space-shell']} id={`${uid}-scene`} role="tabpanel" aria-labelledby={`${uid}-${mode}`} data-conscious-ocean-viewport data-has-replay-card={!!(row || point)}>
        <div className={css['scene-mount']} data-scene-state={projection ? 'ready' : 'empty'} ref={mount} hidden={showList || !projection} />
        <div className={css['label-layer']} id={`${uid}-labels`} ref={labels} data-ocean-label-layer hidden={!showObjectLabels || showList || !projection} />
        <div className={css['space-hud']}>
          <span>{t('layout')} · <strong>{t('stable')}</strong></span>
          <span>{t('provenance')} · <strong>{t(evidence === 'complete' ? 'evidenceComplete' : evidence === 'partial' ? 'evidencePartial' : full ? evidenceKeys[full.aggregationCore.evidence] : 'statusUnavailable')}</strong></span>
          <span>{t('window')} · <strong>{t(windowKey)}{eventWindow ? ` · ${eventWindow.entries.length}` : ''}</strong></span>
          {detailTier && <span>{t('lod')} · <strong>{t(detailTier)} · {t('observedNodes', { count: projection?.sources.length ?? 0 })} · {diagnostics?.renderer.calls} {t('drawCalls')}</strong></span>}
        </div>
        <div className={css['canvas-navigation']}>
          <CanvasNavigation t={t} path={canvasPath} request={activeRequest} selection={selectedLabel} selectionUnavailable={selectedId!==undefined}
            openRequest={openCurrentRequest} locateSelection={()=>selectedObject && focusCanvasObject(selectedObject.id)} backTo={backTo}/>
          <div className={css['compact-actions']}>
            <button type="button" className={css['rail-toggle']} aria-expanded={railOpen} onClick={() => { setRailOpen(!railOpen); setInspectOpen(false) }}>{t(navigationTitles[mode])}{mode==='context' && selectedInput!==undefined && ' · '+t('inputNumber',{n:selectedInput+1})}</button>
            <button type="button" ref={inspectorToggle} className={css['inspector-toggle']} aria-expanded={!!inspectOpen} aria-controls={inspectorId}
              onClick={inspectOpen ? closeInspector : showInspector}>{t(inspectOpen?'inspector':'openInspector')}</button>
          </div>
        </div>
        {(row || point) && <ReplayPositionCard t={t} point={point} position={point ? events.indexOf(point)+1 : 0} total={events.length}
          frozen={pinned!==undefined || !!cursor} targets={stepTargets} edge={edgeLabels} note={knownTarget && t(knownTarget)}
          inspectorId={inspectorId} inspect={openStepEvidence}/>}
        {packing && (mode==='trace'||mode==='replay'||candidate||contribution) && <PackingCanvasGuide t={t} controls={packing}/>}
        {!projection && mode==='galaxy' && areas.some(a=>a.regions.length) ? <section className={css['world-directory']} aria-label={t('worldDirectory')}><h3>{t('worldDirectory')}</h3>
          {areas.filter(a=>a.regions.length).map(a=><button type="button" key={a.key} onClick={()=>openArea(a)}>{a.label}<small>{t('mapSources',{n:a.sources.length})}</small></button>)}
        </section> : !projection && <div className={css.notice} role="status">{t(mismatched?'attemptMismatch':pinned!==undefined && !row?.traceId?'independentMap':loadKey)}</div>}
        {failure && !fallback && <div className={css.notice} role="status">{t(failure.code === 'webgl2-unavailable' ? 'rendererUnavailable' : 'rendererFailed')}</div>}
        {projection && showList && <div className={css['two-d-view']} data-visible="true">
          <h2>{t(fallback ? 'fallback' : 'twoDTitle')}</h2>
          <div className={css['two-d-list']} data-ocean-object-list>
            {list.map(item => <button type="button" className={css['two-d-row']} key={item.id} data-object-id={item.id}
              data-current-target={feedback?.targets.includes(item.id) || undefined} aria-label={item.item.label} aria-pressed={canvasSelection === item.id} onClick={() => pick(item.id)}
              onDoubleClick={() => enter(item.id)} onKeyDown={event => {
                if (event.key === 'Enter' && (canEnter(item) || (item.kind === 'aggregation-core' && sessionKey))) { event.preventDefault(); enter(item.id) }
              }}>
              <strong>{t(objectKeys[item.kind])}</strong><span>{feedback?.targets.includes(item.id) && <b aria-hidden="true">{feedback.glyph} </b>}{item.item.label}</span>
              <span>{item.parentId && index?.descriptors.get(item.parentId)?.item.label}</span><span>{item.kind === 'source' && item.item.origin && <>{t(item.item.origin)} · </>}{item.kind === 'source' && item.item.state !== 'idle' ? t(sourceStates[item.item.state]) : t(evidenceKeys[item.item.evidence])}</span>
            </button>)}
            {(mode==='trace'||mode==='replay') && (mode==='trace' ? visibleDecisions : events).map((event,i) => <button type="button" className={css['two-d-row']} key={event.eventSeq}
              aria-pressed={event.eventSeq === shownEvent} onClick={() => selectEvent(event)}>
              <strong>{mode==='replay' ? t('replayStep',{n:i+1}) : t('traceDecisions')}</strong><span>{t(event.label)}</span>
              <span>{event.eventSeq <= (shownEvent ?? -1) && event.activation?.sourceRefs.map(sceneName).filter(Boolean).join(', ')}</span><span>{t(event.eventSeq <= (shownEvent ?? -1) ? 'observed' : 'afterCursor')}</span>
            </button>)}
          </div>
        </div>}
      </div>
      <aside ref={inspector} id={inspectorId} className={css.inspector} aria-label={t('inspector')} data-expanded={inspectOpen} data-inspector-view={page.kind}
        onKeyDown={event=>{if (event.key==='Escape' && !event.defaultPrevented) {event.stopPropagation(); closeInspector()}}}>
        <div className={css['inspector-heading']} data-inspector-heading><div className={css['inspector-head']}>
          <button type="button" className={css['heading-icon']} aria-label={namedBack} title={namedBack} disabled={!previous && page.kind==='object' && !row} onClick={back}>‹</button>
          <h2>{t('inspector')}</h2>
          {sessionKey && page.kind!=='catalogue' && <button type="button" className={css['history-action']} onClick={()=>go({kind:'catalogue'})}>{t('requestList')}</button>}
          <button type="button" className={css['heading-icon']} data-close-inspector aria-label={t('closeInspector')} title={t('closeInspector')} onClick={closeInspector}>×</button>
        </div>
          <InspectorBreadcrumbs trail={trail} t={t} restore={restoreAncestor}/>
        </div>
        <div ref={readingBody} className={css['inspector-body-scroll']} data-inspector-body>
          {request.needsHistory && <button type="button" className={css['request-entry']} disabled={request.historyStatus==='loading'} onClick={()=>void request.hydrate()}>
            {t(request.historyStatus==='failed'?'retryLoad':request.historyStatus==='loading'?'loading':'earlier')}</button>}
          <div key={readingViewKey} className={css['inspector-page']} data-inspector-content>
            {page.kind==='area' ? selectedArea ? <><AreaDetails t={t} area={selectedArea} worldLoaded={!!world || !!full}
              sourceId={page.sourceId} openSource={openSource} openInput={openInput} settings={()=>go({kind:'settings'})}/>{explanation}</> : <p>{t('areaUnlinked')}</p>
              : page.kind==='stage' && packing && point ? <PackingStage t={t} point={point} prompt={row?.prompt?.preview} controls={packing}
                name={sceneName} locate={locate} compiled={feedback?.label==='stageCompiled' ? feedback.targets : undefined} summary={openCurrentRequest}/>
              : page.kind==='packing-candidate' ? candidate ? <><PackingCandidateDetails t={t} candidate={candidate} name={candidateName(candidate)} point={point}
                seek={step=>selectEvent(step,true)} read={openSentMessage}
                locate={candidateSource(candidate)?()=>focusCanvasObject(candidate.id):undefined}/>{explanation}</> : <p>{t('packingNoCurrentEvidence')}</p>
              : page.kind==='packing-contribution' ? contribution ? <PackingContributionDetails t={t} contribution={contribution} fragments={contributionFragments}
                seek={step=>selectEvent(step,true)} read={openSentMessage} full={()=>openContributionRequest(contribution)}/> : <p>{t('packingNoCurrentEvidence')}</p>
              : page.kind!=='object' ? <RequestCards t={t} page={page} go={go} rows={rows} row={row} call={call} messages={messages}
                steps={page.kind==='decisions' ? visibleDecisions : events} point={point} references={<>{explanation}{references}</>} compiled={feedback?.label==='stageCompiled' ? feedback.targets : undefined}
                choose={chooseRequest} selectStep={selectEvent} name={sceneName} locate={locate} locateSource={focusCanvasObject} cutoff={cutoff}
                prepared={prepared} sentSections={sentSections} messagePaths={messagePaths}/>
                : <ObjectInspector t={t} explanation={explanation} references={references} visibleRecord={record} full={full} inspectorEvent={inspectorEvent} submissionConfirmed={submissionConfirmed}
                  sessionKey={sessionKey} request={request} historyComplete={historyComplete} go={go} locate={locate} enter={enter}
                  selectEvent={selectEvent} sceneName={sceneName} statusKey={statusKey} emptyModeText={emptyModeText}/>}
          </div>
        </div>
      </aside>
    </div>
    <ReplayControls t={t} events={events} point={point} playing={playing} active={presentationActive && mode==='replay'} frozen={pinned!==undefined || !!cursor}
      traceId={full?.traceId} statusKey={statusKey} selectEvent={selectEvent} setPlaying={setPlaying} setCursor={setCursor}
      toggle={()=>{
          if (!playing) {
            if (row && pinned===undefined) setPinned(row.seq)
            go({kind:'stage'}, page.kind==='stage','step')
            const first = events[0]
            if (first && (current===undefined || current===events.at(-1)?.eventSeq)) setCursor({traceId:first.traceId,eventSeq:first.eventSeq})
          }
          setMode('replay')
          setPlaying(!playing)
      }} follow={()=>{
          go({kind:'stage'},false,'request')
          setPinned(undefined)
          setCursor(undefined)
          setSelection(undefined)
          setPath([])
          setMode('trace')
      }}/>
  </section>
}
