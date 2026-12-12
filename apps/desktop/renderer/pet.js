/** View interactions for the isolated desktop pet document. */
async function mountDesktopPet(api) {
  const element = id => document.getElementById(id)
  const pet = element('pet')
  const avatar = element('avatar')
  const actions = element('actions')
  const bubble = element('reply')
  const replyTitle = element('reply-title')
  const replyText = element('reply-text')
  const replyPhase = element('reply-phase')
  const replyMark = element('reply-mark')
  const replyAnnouncement = element('reply-announcement')
  const write = element('write')
  const preparing = element('voice-preparing')
  const voiceButton = element('voice')
  const confirmVoice = element('confirm-voice')
  const voiceReady = element('voice-ready')
  const meter = element('voice-meter')
  const mic = element('mic')
  const speaker = element('speaker')
  const returnButton = element('return')
  const closeButton = element('close')
  const composer = element('composer')
  const input = element('text')
  const personaLabel = element('persona')
  const send = element('send')
  const details = element('details')
  const workspace = element('workspace')
  const session = element('session')
  const bind = element('bind')
  const newChat = element('new')
  const message = element('message')
  const messageId = element('message-id')
  const openSession = element('open-session')
  const observeSession = element('observe-session')
  const status = element('status')
  const copy = await api.copy()
  const labels = copy.session
  document.documentElement.lang = copy.language
  actions.setAttribute('aria-label', copy.actions)
  preparing.setAttribute('aria-label', labels.preparingVoice)
  voiceReady.setAttribute('aria-label', labels.voiceReady)
  for (const [id, label] of [['write', labels.write], ['return', copy.returnToMain], ['close', copy.close],
    ['send', labels.send], ['options', labels.options], ['back', labels.back], ['voice', labels.voice],
    ['prepare-write', labels.write], ['cancel-voice', labels.cancelVoice], ['voice-write', labels.write],
    ['mic', labels.startMicrophone], ['speaker', labels.startSpeaker], ['end-voice', labels.endVoice],
    ['collapse', labels.collapse], ['collapse-preparing', labels.collapse], ['collapse-voice', labels.collapse]]) {
    element(id).setAttribute('aria-label', label)
    element(id).title = label
  }
  for (const [id, label] of [['choices-label', labels.choices], ['workspace-label', labels.workspace],
    ['session-label', labels.session], ['bind', labels.attach], ['new', labels.create], ['recent-label', labels.recent],
    ['open-session', copy.returnToMain], ['observe-session', labels.textCompanion],
    ['confirm-voice', labels.confirmVoice], ['quiet-voice', labels.quietVoice], ['restore-text', labels.restoreText],
    ['collapse-details', labels.collapse], ['close-details', copy.close]]) {
    element(id).textContent = label
  }

  let pointerInside = false
  let collapseTimer
  let mode = 'idle'
  let snapshot
  let pending
  let bridgeFailure = false
  let updatedChoices
  let actionsRevealed = false
  let manuallyCollapsed = false
  let pointerDrag
  let dragFrame
  let ignoreDragClick = false
  let positionUnsaved = false
  let reply
  let replyDismissed = false
  let replyUntil = 0
  let replyTimer
  let layoutKey = 'idle:false'
  let voiceState
  let voiceFeedback = ''
  let voiceFeedbackTimer
  const drafts = new Map()
  const liveReplyPhases = new Set(['sending', 'queued', 'thinking', 'replying', 'waiting'])
  const replyLabels = {
    sending: labels.replySending, queued: labels.replyQueued, thinking: labels.replyThinking, replying: labels.replyReplying,
    replied: labels.replyReplied, failed: labels.replyFailed, unknown: labels.replyUnknown, stopped: labels.replyStopped,
    waiting: labels.replyWaiting, blocked: labels.replyBlocked, unfinished: labels.replyUnfinished, checkSession: labels.replyCheckSession,
  }
  const voiceIssues = { busy: labels.voiceBusy, resources: labels.voiceResources, changed: labels.voiceChanged,
    failed: labels.voiceFailed, capture: labels.voiceCaptureFailed }
  const interpolate = (template, name, value) => template.replace(`{${name}}`, () => String(value))
  const draftKey = () => snapshot?.binding.sessionId || `workspace:${snapshot?.binding.workspaceId ?? ''}`
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text }
  const petHasFocus = () => document.hasFocus() && pet.contains(document.activeElement)
  const canOpenBound = () => snapshot?.status === 'ready' && snapshot.sessionReady
  const canStartVoice = () => snapshot?.status === 'ready' && !snapshot.busy && !snapshot.saving
    && snapshot.voiceIssue !== 'voiceStopping' && snapshot.voiceIssue !== 'voiceStopFailed'
    && snapshot.voiceIssue !== 'deviceStopFailed'
  function nameAction(button, label) {
    button.setAttribute('aria-label', label)
    button.title = label
  }

  function showActions(visible) {
    clearTimeout(collapseTimer)
    actionsRevealed = visible && !manuallyCollapsed
    render()
  }

  function renderDock() {
    const retry = snapshot?.voiceIssue === 'voiceStopFailed'
    const consenting = !retry && voiceState?.phase === 'consent'
    const preparingVoice = consenting || (!retry && voiceState?.phase === 'preparing')
    const hasVoice = retry || voiceState?.phase === 'ready'
    preparing.hidden = manuallyCollapsed || mode !== 'idle' || !preparingVoice
    voiceReady.hidden = manuallyCollapsed || mode !== 'idle' || !hasVoice
    actions.hidden = mode !== 'idle' || !actionsRevealed || preparingVoice || hasVoice
    confirmVoice.hidden = !consenting
    voiceButton.disabled = !canStartVoice()
    confirmVoice.disabled = !canStartVoice() || !snapshot.sessionReady
    mic.disabled = retry || (!voiceState?.microphone && !canStartVoice())
    speaker.disabled = retry || (!voiceState?.speaker && !canStartVoice())
    nameAction(element('end-voice'), retry ? labels.retryVoiceStop : labels.endVoice)
    element('preparing-dot').hidden = consenting
    element('cancel-consent').hidden = !consenting
    element('voice-detail-actions').hidden = !snapshot?.binding
    const offerText = voiceState?.phase === 'quiet' && !snapshot?.textOnly && !snapshot?.voiceIssue
    element('quiet-voice').hidden = offerText
    element('restore-text').hidden = !offerText
    element('restore-text').disabled = !canStartVoice()
    mic.setAttribute('aria-pressed', String(!!voiceState?.microphone))
    speaker.setAttribute('aria-pressed', String(!!voiceState?.speaker))
    nameAction(mic, voiceState?.microphone ? labels.stopMicrophone : labels.startMicrophone)
    nameAction(speaker, voiceState?.speaker ? labels.stopSpeaker : labels.startSpeaker)
    nameAction(voiceButton, voiceState?.phase === 'quiet' ? labels.resumeVoice : labels.voice)
    avatar.toggleAttribute('data-listening', !!voiceState?.listening)
    meter.toggleAttribute('data-listening', !!(hasVoice && voiceState?.microphone && voiceState.listening))
    const level = meter.hasAttribute('data-listening') && typeof voiceState.level === 'number' && Number.isFinite(voiceState.level)
      ? Math.min(1, Math.max(0, voiceState.level)) : 0
    meter.style.setProperty('--voice-level', String(level))
    avatar.toggleAttribute('data-quiet', voiceState?.phase === 'quiet')
    avatar.setAttribute('aria-expanded', String(mode !== 'idle' || !actions.hidden || !preparing.hidden || !voiceReady.hidden || !bubble.hidden))
  }

  function changeMode(next) {
    closeMenu(false)
    mode = next
    pet.dataset.mode = mode
    composer.hidden = mode !== 'text'
    details.hidden = mode !== 'details'
    if (mode === 'details') updateChoices(true)
    showActions(mode === 'idle')
  }

  function collapsePet() {
    manuallyCollapsed = true
    setText(replyAnnouncement, '')
    changeMode('idle')
    avatar.focus({ preventScroll: true })
  }

  function updateReply(next) {
    const previous = reply
    if (next?.token !== previous?.token) {
      replyDismissed = false
      replyUntil = 0
    }
    if (next && !liveReplyPhases.has(next.phase) && replyUntil === 0) replyUntil = Date.now() + 4500
    if (!next || liveReplyPhases.has(next.phase)) replyUntil = 0
    if (!manuallyCollapsed && (next?.phase !== previous?.phase || next?.token !== previous?.token)) {
      setText(replyAnnouncement, next?.companion ? `${next.title} ${next.text}` : next ? replyLabels[next.phase] : '')
    }
    reply = next
  }

  function scheduleReplyDismiss() {
    clearTimeout(replyTimer)
    if (bubble.hidden || replyUntil === 0 || pointerInside || petHasFocus()) return
    replyTimer = setTimeout(() => {
      if (pointerInside || petHasFocus()) return
      replyDismissed = true
      render()
    }, Math.max(300, replyUntil - Date.now()))
  }

  function renderReply() {
    const visible = !manuallyCollapsed && reply !== undefined && mode !== 'details' && !replyDismissed
      && (!reply.companion || reply.sessionId === snapshot?.binding.sessionId)
    bubble.hidden = !visible
    avatar.toggleAttribute('data-reply-hidden', !manuallyCollapsed && replyDismissed && reply?.phase === 'replied')
    if (visible) {
      const phaseLabel = reply.companion ? '' : replyLabels[reply.phase]
      const hasSession = canOpenBound() && reply.sessionId === snapshot.binding.sessionId
      bubble.dataset.phase = reply.phase
      bubble.dataset.messageId = reply.messageId ?? ''
      bubble.title = reply.companion ? labels.openReply : hasSession ? `${phaseLabel} · ${labels.openReply}` : phaseLabel
      bubble.setAttribute('aria-label', bubble.title)
      bubble.setAttribute('aria-disabled', String(!hasSession))
      setText(replyTitle, reply.title)
      setText(replyPhase, phaseLabel)
      setText(replyMark, reply.phase === 'replied' && !reply.companion ? '✓' : '')
      const preview = reply.text || (reply.phase === 'replied' ? labels.nonText : '')
      replyText.hidden = preview === ''
      setText(replyText, preview)
    }
    const windowMode = manuallyCollapsed ? 'collapsed' : mode === 'idle' && !status.hidden ? 'voice' : mode
    const messageId = visible && reply?.companion ? reply.messageId : undefined
    const nextLayout = `${windowMode}:${visible}${messageId === undefined ? '' : `:${messageId}`}`
    if (layoutKey !== nextLayout) {
      layoutKey = nextLayout
      const layout = messageId === undefined ? api.layout(windowMode, visible) : api.layout(windowMode, visible, messageId)
      void layout.catch(console.error)
    }
    scheduleReplyDismiss()
  }

  function invoke(kind, extra = {}) {
    if (snapshot?.status !== 'ready' || snapshot.busy || pending !== undefined) return
    const token = crypto.randomUUID()
    pending = { kind, token, draft: draftKey() }
    bridgeFailure = false
    render()
    void api.command({ kind, token, binding: snapshot.binding, ...extra }).then(delivered => {
      if (!delivered) failedCommand(token)
    }).catch(() => { failedCommand(token) })
  }

  function failedCommand(token) {
    if (pending?.token !== token) return
    pending = undefined
    bridgeFailure = true
    render()
  }

  function openBoundSession(messageId) {
    if (!canOpenBound()) {
      changeMode('details')
      return
    }
    const command = { kind: 'open', token: crypto.randomUUID(), binding: snapshot.binding, ...(messageId && { messageId }) }
    void api.command(command).catch(console.error)
  }

  function showVoiceFailure(stopping) {
    voiceFeedback = stopping ? labels.voiceStopFailed : labels.voiceUnavailable
    clearTimeout(voiceFeedbackTimer)
    voiceFeedbackTimer = setTimeout(() => { voiceFeedback = ''; render() }, 3500)
    render()
  }

  function voiceAction(action) {
    const stopping = ['stopMicrophone', 'stopSpeaker', 'cancel', 'end', 'quiet'].includes(action)
    if (!snapshot?.binding || (!stopping && !canStartVoice())) return
    voiceFeedback = ''
    void api.command({ kind: 'voice', action, binding: snapshot.binding })
      .then(accepted => { if (!accepted) showVoiceFailure(stopping) }).catch(() => { showVoiceFailure(stopping) })
  }

  const choices = new Map()
  let expanded

  function closeMenu(restore) {
    if (!expanded) return
    const trigger = expanded
    expanded = undefined
    trigger.setAttribute('aria-expanded', 'false')
    const menu = element(`${trigger.id}-menu`)
    menu.hidden = true
    menu.replaceChildren()
    if (restore) trigger.focus()
  }

  function openMenu(trigger, edge) {
    const rows = choices.get(trigger)
    if (!rows || trigger.disabled) return
    closeMenu(false)
    const menu = element(`${trigger.id}-menu`)
    expanded = trigger
    trigger.setAttribute('aria-expanded', 'true')
    const buttons = rows.map(row => {
      const option = document.createElement('button')
      option.type = 'button'
      option.tabIndex = -1
      option.setAttribute('role', 'menuitemradio')
      option.setAttribute('aria-checked', String(row.value === trigger.value))
      option.textContent = row.text
      option.addEventListener('click', () => {
        closeMenu(true)
        if (trigger.value === row.value) return
        trigger.value = row.value
        if (trigger === workspace) session.value = ''
        updateChoices(false)
        render()
      })
      return option
    })
    menu.replaceChildren(...buttons)
    menu.hidden = false
    const selected = rows.findIndex(row => row.value === trigger.value)
    buttons[edge === 'end' ? buttons.length - 1 : edge === 'start' ? 0 : Math.max(0, selected)].focus()
  }

  for (const trigger of [workspace, session]) {
    const menu = element(`${trigger.id}-menu`)
    trigger.addEventListener('click', () => expanded === trigger ? closeMenu(true) : openMenu(trigger))
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      openMenu(trigger, event.key === 'ArrowUp' ? 'end' : 'start')
    })
    menu.addEventListener('keydown', event => {
      const count = menu.children.length
      const at = Array.from(menu.children).indexOf(event.target)
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeMenu(true)
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
        : (at + (event.key === 'ArrowUp' ? -1 : 1) + count) % count
      menu.children[next].focus()
    })
    trigger.closest('.choice').addEventListener('focusout', event => {
      if (expanded === trigger && !event.currentTarget.contains(event.relatedTarget)) closeMenu(false)
    })
  }
  pet.addEventListener('pointerdown', event => {
    if (expanded && !expanded.closest('.choice').contains(event.target)) closeMenu(false)
  })

  function replaceOptions(trigger, first, rows, value, suffix = () => '') {
    const options = [{ text: first, value: '' }, ...rows.map(row => ({ text: row.title + suffix(row), value: row.id }))]
    const selected = options.find(option => option.value === value)
    if (!selected) options.push({ text: value, value })
    const previous = choices.get(trigger)
    if (expanded === trigger && (trigger.value !== value || previous.length !== options.length
      || options.some(({ text, value }, index) => text !== previous[index].text || value !== previous[index].value))) {
      closeMenu(true)
    }
    choices.set(trigger, options)
    trigger.value = value
    setText(trigger, selected?.text ?? value)
  }

  function updateChoices(reset) {
    const next = snapshot?.binding
    if (next === undefined || !snapshot.catalogue) return
    const workspaces = snapshot.workspaces
    const sessions = snapshot.suggestions
    const old = updatedChoices
    const current = reset || old?.workspaceId !== next.workspaceId || old?.sessionId !== next.sessionId
    const selectedWorkspace = current ? next.workspaceId : workspace.value
    const selectedSession = current ? next.sessionId : session.value
    const members = workspaces.find(row => row.id === selectedWorkspace)?.sessions
    const available = selectedWorkspace === '' ? sessions : sessions.filter(row => members?.includes(row.id))
    replaceOptions(workspace, labels.noWorkspace, workspaces, selectedWorkspace)
    replaceOptions(session, labels.noSession, available, selectedSession, row => row.current ? ` · ${labels.current}` : '')
    updatedChoices = next
  }

  function render() {
    const ready = snapshot?.status === 'ready'
    const blocked = snapshot?.busy || pending !== undefined
    const problem = snapshot?.selectionProblem
    write.disabled = !ready
    const persona = snapshot?.identity
    const name = persona === undefined ? 'Aevora' : interpolate(interpolate(labels.persona, 'name', persona.displayName), 'version', persona.version)
    avatar.title = name
    const voiceLabel = voiceState?.listening ? labels.listening : voiceState?.phase === 'quiet' ? snapshot?.textOnly ? labels.textOnly : labels.voiceQuiet : ''
    avatar.setAttribute('aria-label', [name, copy.actions, voiceLabel].filter(Boolean).join(' · '))
    personaLabel.hidden = persona === undefined
    personaLabel.textContent = name
    input.placeholder = snapshot?.sessionTitle === undefined ? labels.start : interpolate(labels.continuing, 'name', snapshot.sessionTitle)
    input.setAttribute('aria-label', input.placeholder)
    input.disabled = !ready || problem !== undefined
    input.readOnly = !!blocked
    send.disabled = input.disabled || input.readOnly || input.value.trim() === '' || (!!snapshot.binding.sessionId && !snapshot.sessionReady)
    const receipt = snapshot?.notice
    const notice = (receipt?.kind === 'sendUnknown' || receipt?.kind === 'sendRejected')
      && receipt.sessionId !== snapshot.binding.sessionId ? undefined : receipt
    const audioFeedback = voiceFeedback || (snapshot?.voiceIssue ? labels[snapshot.voiceIssue]
      : voiceState?.issue ? voiceIssues[voiceState.issue] : voiceState?.playbackIssue ? labels[voiceState.playbackIssue]
      : voiceState?.phase === 'consent' ? labels.voiceConsent
      : voiceState?.phase === 'quiet' && (mode !== 'idle' || actionsRevealed) ? voiceLabel : '')
    const feedback = audioFeedback || (bridgeFailure ? labels.bindingUnavailable : positionUnsaved ? labels.positionUnsaved
      : notice && notice.kind !== 'sent' ? interpolate(labels[notice.kind], 'id', notice.requestId ?? notice.sessionId ?? '')
      : problem ? labels[problem] : snapshot?.status === 'unavailable' ? labels.bindingUnavailable
      : !ready ? labels.loading : '')
    status.hidden = manuallyCollapsed || feedback === '' || (mode === 'idle' && !audioFeedback && !bridgeFailure && !positionUnsaved)
    setText(status, feedback)
    status.title = feedback
    renderReply()
    renderDock()
    if (mode !== 'details') return
    openSession.hidden = !snapshot?.sessionReady
    openSession.disabled = !!blocked
    observeSession.hidden = !snapshot?.observationReady
    observeSession.disabled = !!blocked
    if (!snapshot?.catalogue || !ready || blocked) closeMenu(false)
    if (!snapshot?.catalogue || !ready) {
      workspace.disabled = session.disabled = bind.disabled = newChat.disabled = true
      return
    }
    const alternative = workspace.value !== snapshot.binding.workspaceId || session.value !== snapshot.binding.sessionId
    const selected = snapshot.workspaces.find(row => row.id === workspace.value)
    const owners = snapshot.workspaces.filter(row => row.sessions.includes(session.value))
    const target = workspace.value ? selected?.title : session.value ? owners.length === 1 ? owners[0].title : undefined : labels.defaultWorkspace
    element('destination').textContent = target === undefined ? labels.selectWorkspace : interpolate(labels.destination, 'name', target)
    workspace.disabled = !!blocked
    session.disabled = !!blocked
    bind.disabled = !!blocked || !alternative
    newChat.disabled = !!blocked || alternative || target === undefined || problem !== undefined
    const latest = snapshot.latest
    message.textContent = latest ? latest.text || labels.nonText : labels.noMessage
    message.dataset.messageId = latest?.id ?? ''
    message.dataset.messageSeq = latest?.seq ?? ''
    messageId.textContent = latest ? `${labels.messageId} · ${latest.id}` : ''
  }

  api.subscribePlacement(placement => {
    pet.style.setProperty('--avatar-x', `${placement.avatarX}px`)
    pet.style.setProperty('--avatar-y', `${placement.avatarY}px`)
    pet.style.setProperty('--panel-gap', `${placement.panelGap}px`)
    pet.style.setProperty('--panel-height', `${placement.panelHeight}px`)
    pet.toggleAttribute('data-dock-above', placement.dockAbove)
    pet.toggleAttribute('data-panel-below', placement.panelBelow)
  })

  api.subscribe(next => {
    const priorDraft = draftKey()
    snapshot = next
    const theme = snapshot?.theme
    const root = document.documentElement
    if (root.dataset.dsTheme !== theme) {
      if (['light', 'dark', 'azure-bloom', 'aevora', 'aevora-rain', 'aevora-whale'].includes(theme)) root.dataset.dsTheme = theme
      else delete root.dataset.dsTheme
    }
    voiceState = snapshot?.voice
    updateReply(snapshot?.reply?.hidden ? undefined : snapshot?.reply)
    bridgeFailure = false
    const currentDraft = draftKey()
    if (priorDraft !== currentDraft) {
      if (pending?.kind === 'send' && snapshot?.reply?.token === pending.token
        && snapshot.reply.sessionId === snapshot.binding.sessionId && drafts.has(pending.draft) && !drafts.has(currentDraft)) {
        drafts.set(currentDraft, drafts.get(pending.draft))
      }
      input.value = drafts.get(currentDraft) ?? ''
    }
    if (pending !== undefined && snapshot?.settled === pending.token) {
      if (pending.kind === 'send' && snapshot.notice?.kind === 'sent') {
        drafts.delete(pending.draft)
        if (snapshot.binding.sessionId === snapshot.notice.sessionId) {
          drafts.delete(currentDraft)
          input.value = ''
        }
      }
      pending = undefined
    }
    if (!snapshot) {
      pending = undefined
      if (mode !== 'idle') changeMode('idle')
    }
    if (mode === 'details') updateChoices(false)
    render()
  })

  function scheduleCollapse() {
    clearTimeout(collapseTimer)
    collapseTimer = setTimeout(() => {
      if (!pointerInside && !petHasFocus()) showActions(false)
    }, 300)
  }
  function revealFromPointer(event) {
    if (event.pointerType === 'touch') return
    pointerInside = true
    showActions(true)
    scheduleReplyDismiss()
  }
  pet.addEventListener('pointerenter', revealFromPointer)
  avatar.addEventListener('pointerenter', revealFromPointer)
  pet.addEventListener('pointerleave', () => {
    pointerInside = false
    scheduleCollapse()
    scheduleReplyDismiss()
  })
  pet.addEventListener('focusin', () => { showActions(true); scheduleReplyDismiss() })
  pet.addEventListener('focusout', () => { scheduleCollapse(); queueMicrotask(scheduleReplyDismiss) })
  avatar.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    ignoreDragClick = false
    if (event.pointerType === 'touch') return
    const box = avatar.getBoundingClientRect()
    pointerDrag = {
      pointerId: event.pointerId, startX: event.screenX, startY: event.screenY,
      grabX: event.clientX - box.left - box.width / 2, grabY: event.clientY - box.top - box.height / 2,
      moved: false,
    }
    avatar.setPointerCapture(event.pointerId)
  })
  avatar.addEventListener('pointermove', event => {
    const drag = pointerDrag
    if (drag?.pointerId !== event.pointerId) return
    if (!drag.moved && Math.hypot(event.screenX - drag.startX, event.screenY - drag.startY) < 5) return
    drag.moved = true
    avatar.setAttribute('data-dragging', '')
    if (dragFrame !== undefined) return
    dragFrame = requestAnimationFrame(() => {
      dragFrame = undefined
      void api.drag('move', drag.grabX, drag.grabY).catch(console.error)
    })
  })
  function finishDrag(event, phase) {
    const drag = pointerDrag
    if (drag?.pointerId !== event.pointerId) return
    pointerDrag = undefined
    if (dragFrame !== undefined) cancelAnimationFrame(dragFrame)
    dragFrame = undefined
    avatar.removeAttribute('data-dragging')
    if (!drag.moved) return
    ignoreDragClick = phase === 'drop'
    void api.drag(phase, drag.grabX, drag.grabY).then(saved => {
      if (phase !== 'drop') return
      positionUnsaved = !saved
      render()
    }).catch(console.error)
  }
  avatar.addEventListener('pointerup', event => { finishDrag(event, 'drop') })
  avatar.addEventListener('lostpointercapture', event => { finishDrag(event, 'cancel') })
  avatar.addEventListener('click', event => {
    if (event.detail > 0 && ignoreDragClick) { ignoreDragClick = false; return }
    if (manuallyCollapsed) {
      manuallyCollapsed = false
      replyDismissed = false
      if (replyUntil !== 0) replyUntil = Date.now() + 4500
      showActions(true)
      return
    }
    if (mode !== 'idle') { changeMode('idle'); return }
    if (reply !== undefined) replyDismissed = !replyDismissed
    showActions(true)
  })
  avatar.addEventListener('contextmenu', event => {
    if (!snapshot?.binding) return
    event.preventDefault()
    if (manuallyCollapsed) return
    changeMode('details')
    const restore = element('restore-text')
    element(restore.hidden ? 'quiet-voice' : restore.disabled ? 'back' : 'restore-text').focus()
  })
  bubble.addEventListener('click', () => {
    if (bubble.getAttribute('aria-disabled') === 'true') return
    openBoundSession(reply?.companion ? reply.messageId : undefined)
  })
  pet.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    if (mode === 'idle') {
      if (!preparing.hidden) {
        event.preventDefault(); voiceAction('cancel'); avatar.focus(); return
      }
      if (!actions.hidden || !bubble.hidden || !voiceReady.hidden || !status.hidden) {
        event.preventDefault()
        collapsePet()
      }
      return
    }
    event.preventDefault()
    changeMode(mode === 'details' ? 'text' : 'idle')
    if (mode === 'text') { input.focus(); return }
    avatar.focus()
    showActions(false)
  })
  window.addEventListener('blur', () => { showActions(false); scheduleReplyDismiss() })
  write.addEventListener('click', () => { changeMode('text'); input.focus() })
  voiceButton.addEventListener('click', () => { voiceAction('start') })
  confirmVoice.addEventListener('click', () => { voiceAction('confirm') })
  element('prepare-write').addEventListener('click', () => { voiceAction('cancel'); changeMode('text'); input.focus() })
  element('cancel-voice').addEventListener('click', () => { voiceAction('cancel') })
  element('voice-write').addEventListener('click', () => { changeMode('text'); input.focus() })
  mic.addEventListener('click', () => { voiceAction(voiceState?.microphone ? 'stopMicrophone' : 'startMicrophone') })
  speaker.addEventListener('click', () => { voiceAction(voiceState?.speaker ? 'stopSpeaker' : 'startSpeaker') })
  element('end-voice').addEventListener('click', () => { voiceAction('end') })
  element('restore-text').addEventListener('click', () => { voiceAction('textOnly'); changeMode('idle'); avatar.focus() })
  element('quiet-voice').addEventListener('click', () => { voiceAction('quiet'); changeMode('idle'); avatar.focus() })
  for (const id of ['collapse', 'collapse-preparing', 'collapse-voice', 'collapse-details']) {
    element(id).addEventListener('click', collapsePet)
  }
  element('close-details').addEventListener('click', () => { void api.close().catch(console.error) })
  element('options').addEventListener('click', () => { changeMode('details'); element('back').focus() })
  element('back').addEventListener('click', () => { changeMode('text'); input.focus() })
  input.addEventListener('input', () => {
    if (input.value === '') drafts.delete(draftKey())
    else drafts.set(draftKey(), input.value)
    render()
  })
  bind.addEventListener('click', () => { invoke('bind', { next: { workspaceId: workspace.value, sessionId: session.value } }) })
  newChat.addEventListener('click', () => { invoke('new', { workspaceId: snapshot.destination?.id ?? '' }) })
  openSession.addEventListener('click', () => { changeMode('idle'); showActions(false); openBoundSession() })
  observeSession.addEventListener('click', () => {
    if (!canOpenBound() || !snapshot.observationReady || observeSession.disabled) return
    changeMode('idle')
    showActions(false)
    void api.command({ kind: 'observe', token: crypto.randomUUID(), binding: snapshot.binding }).catch(console.error)
  })
  composer.addEventListener('submit', event => {
    event.preventDefault()
    if (send.disabled) return
    invoke('send', { text: input.value.trim(), workspaceId: snapshot.destination?.id ?? '' })
  })
  returnButton.addEventListener('click', () => {
    avatar.focus()
    showActions(false)
    openBoundSession()
  })
  closeButton.addEventListener('click', () => { void api.close().catch(console.error) })
  avatar.disabled = false
  render()
  await api.connect()
}

if (window.aevoraDesktopPet !== undefined) {
  void mountDesktopPet(window.aevoraDesktopPet).catch(console.error)
}
