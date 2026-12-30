/**
 * Client-side observer that coordinates with the Host unread guard and tracks
 * scroll-to-bottom + continuous focused dwell conditions for the main session.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { fetchBridge } from '@miorin/dsh-http-bridge/client'
import {
  GUARD_ENDPOINT,
  hasViewingReadCondition,
  normalizeConfig,
  type GuardRequest,
  type UnreadConfig,
} from '../lib/protocol.js'
import { ReadConditionTracker, isBottomReached, type ScrollGeometry } from '../lib/read-tracker.js'

const DISARM_SETTLE_MS = 600
const INITIAL_RETRY_MS = 1000
const MAX_RETRY_MS = 30_000

type ClearState =
  | { kind: 'ready'; retryMs: number }
  | { kind: 'sending'; controller: AbortController }
  | { kind: 'waiting'; timer: number }
  | { kind: 'settled' }

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

// One client module per window. A service rebind in that window reuses its guard membership.
const clientId = createClientId()

function isWindowFocusedAndVisible(): boolean {
  return typeof document !== 'undefined'
    && document.visibilityState === 'visible'
    && document.hasFocus()
}

/**
 * Locate the main conversation viewport for `sessionId` once settled in Chat view.
 * Relies on internal DOM markers from `@deepseek-ai/dsh-client-ui-conversation` and
 * `@deepseek-ai/dsh-client-ui-chat` 0.3.0-rc.4 (`data-conversation-content`,
 * `data-conversation-scroll`, `data-chat-flow`, `data-chat-turn-spacer`);
 * re-verify when upgrading DSH.
 */
function findMainChatScroller(sessionId: string): {
  readonly scroller: HTMLElement
  readonly flow: HTMLElement
} | null {
  if (typeof document === 'undefined') return null
  const containers = document.querySelectorAll<HTMLElement>(
    '[data-conversation-content][data-conversation-variant="main"][data-content-phase="active"]',
  )
  for (const container of containers) {
    if (container.getAttribute('data-conversation-session') !== sessionId) continue
    const scroller = container.querySelector<HTMLElement>('[data-conversation-scroll]')
    if (scroller === null) continue
    const flow = scroller.querySelector<HTMLElement>('[data-chat-flow]')
    if (flow === null) continue
    return { scroller, flow }
  }
  return null
}

function readScrollGeometry(scroller: HTMLElement): ScrollGeometry {
  const spacer = scroller.querySelector<HTMLElement>('[data-chat-turn-spacer]')
  const spacerHeight = spacer === null ? 0 : Number.parseFloat(spacer.style.height) || 0
  return {
    scrollTop: scroller.scrollTop,
    clientHeight: scroller.clientHeight,
    scrollHeight: scroller.scrollHeight,
    spacerHeight,
  }
}

function latestEndedTurn(binding: SessionBinding | undefined): number {
  if (binding === undefined) return 0
  let maxTurn = 0
  for (const entry of binding.eventSource.getSnapshot().entries) {
    if (entry.event.type === 'turn/end' && entry.event.data.turn > maxTurn) {
      maxTurn = entry.event.data.turn
    }
  }
  return maxTurn
}

export function installReadObserver(
  ctx: Pick<Context, 'uiSession' | 'layout' | 'sessions'>,
  form: ConfigForm<UnreadConfig>,
): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}

  const tracker = new ReadConditionTracker()
  const knownUnread = new Set<string>()

  let disposed = false
  let pageHidden = false
  let selectedId: SessionId | undefined
  let binding: SessionBinding | undefined
  let releaseBinding = (): void => {}
  let observedMaxTurn = 0
  let clear: ClearState = { kind: 'ready', retryMs: INITIAL_RETRY_MS }
  let layoutSettled = false
  let settleFrames: number[] = []
  let dwellTimer: number | undefined
  let disarmTimer: number | undefined
  let disarmArmed = false

  let attachedScroller: HTMLElement | null = null
  let attachedFlow: HTMLElement | null = null
  let resizeObserver: ResizeObserver | null = null
  let mutationObserver: MutationObserver | null = null

  function currentConfig(): UnreadConfig {
    return normalizeConfig(form.getSnapshot().value)
  }

  function postGuard(request: Exclude<GuardRequest, { action: 'clear' }>, keepalive = false): void {
    if (disposed) return
    void fetchBridge(GUARD_ENDPOINT, {
      method: 'POST',
      json: request,
      keepalive,
    }).catch(() => {})
  }

  function resetClear(): void {
    if (clear.kind === 'waiting') window.clearTimeout(clear.timer)
    if (clear.kind === 'sending') clear.controller.abort()
    clear = { kind: 'ready', retryMs: INITIAL_RETRY_MS }
  }

  async function sendClear(sessionId: SessionId, throughTurn: number, retryMs: number): Promise<void> {
    const controller = new AbortController()
    clear = { kind: 'sending', controller }
    const request: GuardRequest = { action: 'clear', sessionId, clientId, throughTurn }
    const response = await fetchBridge(GUARD_ENDPOINT, { json: request, signal: controller.signal })
      .catch(() => undefined)
    if (controller.signal.aborted) return

    // The Host also acknowledges stale receipts and protected manual marks.
    const status = response?.status
    const retryable = status === undefined || status === 408 || status === 429 || status >= 500
    if (!retryable) {
      clear = { kind: 'settled' }
      detachDomWatchers()
      return
    }

    // Keep observing focus and scroll during backoff. Only a fresh evaluation can send again.
    const timer = window.setTimeout(() => {
      clear = { kind: 'ready', retryMs: Math.min(MAX_RETRY_MS, retryMs * 2) }
      evaluateNow()
    }, retryMs)
    clear = { kind: 'waiting', timer }
  }

  function clearDwellTimer(): void {
    if (dwellTimer !== undefined) {
      window.clearTimeout(dwellTimer)
      dwellTimer = undefined
    }
  }

  function clearDisarmTimer(): void {
    if (disarmTimer !== undefined) {
      window.clearTimeout(disarmTimer)
      disarmTimer = undefined
    }
  }

  function cancelSettleFrames(): void {
    for (const id of settleFrames) cancelAnimationFrame(id)
    settleFrames = []
  }

  function detachDomWatchers(): void {
    cancelSettleFrames()
    if (attachedScroller !== null) {
      attachedScroller.removeEventListener('scroll', onScrollActivity)
      attachedScroller.removeEventListener('scrollend', onScrollActivity)
    }
    resizeObserver?.disconnect()
    resizeObserver = null
    mutationObserver?.disconnect()
    mutationObserver = null
    attachedScroller = null
    attachedFlow = null
    layoutSettled = false
  }

  function scheduleLayoutSettle(targetSessionId: SessionId): void {
    cancelSettleFrames()
    layoutSettled = false
    const frame1 = requestAnimationFrame(() => {
      settleFrames = settleFrames.filter(id => id !== frame1)
      const frame2 = requestAnimationFrame(() => {
        settleFrames = settleFrames.filter(id => id !== frame2)
        if (disposed || selectedId !== targetSessionId) return
        layoutSettled = true
        evaluateNow()
      })
      settleFrames.push(frame2)
    })
    settleFrames.push(frame1)
  }

  function onScrollActivity(): void {
    evaluateNow()
  }

  function ensureDomAttached(): boolean {
    if (selectedId === undefined) return false
    const found = findMainChatScroller(selectedId)
    if (found === null) {
      if (attachedScroller !== null) {
        attachedScroller.removeEventListener('scroll', onScrollActivity)
        attachedScroller.removeEventListener('scrollend', onScrollActivity)
        resizeObserver?.disconnect()
        resizeObserver = null
        attachedScroller = null
        attachedFlow = null
        layoutSettled = false
      }
      return false
    }
    if (found.scroller === attachedScroller && found.flow === attachedFlow) {
      return true
    }
    if (attachedScroller !== null) {
      attachedScroller.removeEventListener('scroll', onScrollActivity)
      attachedScroller.removeEventListener('scrollend', onScrollActivity)
    }
    resizeObserver?.disconnect()
    attachedScroller = found.scroller
    attachedFlow = found.flow
    attachedScroller.addEventListener('scroll', onScrollActivity, { passive: true })
    attachedScroller.addEventListener('scrollend', onScrollActivity, { passive: true })
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => { evaluateNow() })
      resizeObserver.observe(found.scroller)
      resizeObserver.observe(found.flow)
    }
    scheduleLayoutSettle(selectedId)
    return true
  }

  function ensureMutationObserver(active: boolean): void {
    if (!active) {
      mutationObserver?.disconnect()
      mutationObserver = null
      return
    }
    if (mutationObserver !== null || typeof MutationObserver !== 'function') return
    const target = document.getElementById('root') ?? document.body
    if (target === null) return
    mutationObserver = new MutationObserver(() => {
      if (selectedId === undefined) return
      const wasAttached = attachedScroller !== null
      const nowAttached = ensureDomAttached()
      if (wasAttached !== nowAttached) evaluateNow()
    })
    mutationObserver.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-content-phase', 'data-conversation-session'] })
  }

  function isSessionUnread(id: SessionId | undefined): boolean {
    if (id === undefined) return false
    return ctx.uiSession.sessionStatus.getSnapshot().get(id)?.completionUnread === true
  }

  function maybeScheduleDisarm(): void {
    if (!disarmArmed || selectedId === undefined) {
      clearDisarmTimer()
      return
    }
    const open = binding?.session.getSnapshot().openState === 'open'
    const ready = ctx.uiSession.sessionStatus.readingReady.getSnapshot()
    if (!open || !ready || !isWindowFocusedAndVisible()) {
      clearDisarmTimer()
      return
    }
    if (disarmTimer !== undefined) return
    const target = selectedId
    disarmTimer = window.setTimeout(() => {
      disarmTimer = undefined
      if (disposed || !disarmArmed || selectedId !== target) return
      disarmArmed = false
      postGuard({ action: 'disarm', sessionId: target, clientId })
    }, DISARM_SETTLE_MS)
  }

  function evaluateNow(): void {
    clearDwellTimer()
    if (disposed || selectedId === undefined) {
      detachDomWatchers()
      return
    }

    const config = currentConfig()
    const unread = isSessionUnread(selectedId)
    if (!unread || !hasViewingReadCondition(config)) {
      resetClear()
      detachDomWatchers()
      tracker.update({ viewing: false, atBottom: false, now: Date.now() })
      return
    }
    if (clear.kind === 'settled') return

    ensureMutationObserver(true)
    const attached = ensureDomAttached()
    const inConversation = ctx.layout.panelInfo.getSnapshot().activePanelId === null
    const open = binding?.session.getSnapshot().openState === 'open'
    const ready = ctx.uiSession.sessionStatus.readingReady.getSnapshot()
    const viewing = ready && isWindowFocusedAndVisible() && inConversation && open && attached && layoutSettled
    const atBottom = viewing && config.requireBottom && attachedScroller !== null
      && isBottomReached(readScrollGeometry(attachedScroller))
    const now = Date.now()

    tracker.update({ viewing, atBottom, now })
    if (clear.kind !== 'ready') return
    const result = tracker.evaluate(config, now)

    if (result.satisfied) {
      void sendClear(selectedId, observedMaxTurn, clear.retryMs)
      return
    }

    if (result.remainingMs !== null) {
      dwellTimer = window.setTimeout(() => {
        dwellTimer = undefined
        evaluateNow()
      }, Math.max(16, result.remainingMs + 16))
    }
  }

  function syncKnownUnread(): void {
    const snapshot = ctx.uiSession.sessionStatus.getSnapshot()
    knownUnread.clear()
    for (const [id, status] of snapshot) {
      if (status.completionUnread) knownUnread.add(id)
    }

    if (selectedId === undefined) return
    maybeScheduleDisarm()
    evaluateNow()
  }

  function resetForCompletion(sessionId: SessionId, turn: number): void {
    observedMaxTurn = turn
    resetClear()
    tracker.resetDwell(Date.now())
    // With no dwell, the previous turn can still be at the bottom until the next render.
    if (attachedScroller !== null && !currentConfig().requireDwell) scheduleLayoutSettle(sessionId)
  }

  function onBindingEvents(): void {
    if (selectedId === undefined || binding === undefined) return
    const nextMaxTurn = latestEndedTurn(binding)
    if (nextMaxTurn > observedMaxTurn) resetForCompletion(selectedId, nextMaxTurn)
    maybeScheduleDisarm()
    evaluateNow()
  }

  function onSessionsListChanged(): void {
    const list = ctx.sessions.list.getSnapshot()
    const nextId = pageHidden ? undefined : (Object.values(list.byId) as readonly SessionSummary[])
      .find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
    const nextBinding = nextId === undefined ? undefined : ctx.sessions.binding(nextId)

    if (nextId !== selectedId) {
      const previousId = selectedId
      releaseBinding()
      releaseBinding = () => {}
      detachDomWatchers()
      clearDwellTimer()
      clearDisarmTimer()
      disarmArmed = false
      resetClear()
      tracker.resetSession()

      if (previousId !== undefined) {
        postGuard({ action: 'leave', sessionId: previousId, clientId }, pageHidden)
      }

      selectedId = nextId
      binding = nextBinding
      observedMaxTurn = latestEndedTurn(nextBinding)

      if (nextId !== undefined) {
        const ready = ctx.uiSession.sessionStatus.readingReady.getSnapshot()
        const currentlyUnread = knownUnread.has(nextId) || isSessionUnread(nextId)
        const wasUnread = !ready || currentlyUnread
        if (wasUnread) {
          disarmArmed = true
        }
        postGuard({
          action: 'enter',
          sessionId: nextId,
          clientId,
          wasUnread,
          wasManualUnread: false,
        })
      }

      if (nextBinding !== undefined) {
        const unsubSession = nextBinding.session.subscribe(() => {
          maybeScheduleDisarm()
          evaluateNow()
        })
        const unsubEvents = nextBinding.eventSource.subscribe(onBindingEvents)
        releaseBinding = () => {
          unsubSession()
          unsubEvents()
        }
      }
      maybeScheduleDisarm()
      evaluateNow()
      return
    }

    if (nextBinding !== binding) {
      releaseBinding()
      binding = nextBinding
      const nextMaxTurn = latestEndedTurn(nextBinding)
      if (nextId !== undefined && nextMaxTurn !== observedMaxTurn) resetForCompletion(nextId, nextMaxTurn)
      if (nextBinding !== undefined) {
        const unsubSession = nextBinding.session.subscribe(() => {
          maybeScheduleDisarm()
          evaluateNow()
        })
        const unsubEvents = nextBinding.eventSource.subscribe(onBindingEvents)
        releaseBinding = () => {
          unsubSession()
          unsubEvents()
        }
      } else {
        releaseBinding = () => {}
      }
      maybeScheduleDisarm()
      evaluateNow()
    }
  }

  const onVisibilityOrFocus = (): void => {
    maybeScheduleDisarm()
    evaluateNow()
  }

  const onPageHide = (): void => {
    pageHidden = true
    onSessionsListChanged()
  }

  const onPageShow = (): void => {
    pageHidden = false
    onSessionsListChanged()
  }

  // Seed initial unread snapshot before observing selection.
  for (const [id, status] of ctx.uiSession.sessionStatus.getSnapshot()) {
    if (status.completionUnread) knownUnread.add(id)
  }

  const unsubList = ctx.sessions.list.subscribe(onSessionsListChanged)
  const unsubStatus = ctx.uiSession.sessionStatus.subscribe(syncKnownUnread)
  const unsubReady = ctx.uiSession.sessionStatus.readingReady.subscribe(() => {
    maybeScheduleDisarm()
    evaluateNow()
  })
  const unsubLayout = ctx.layout.panelInfo.subscribe(() => { evaluateNow() })
  const unsubForm = form.subscribe(() => { evaluateNow() })

  document.addEventListener('visibilitychange', onVisibilityOrFocus)
  window.addEventListener('focus', onVisibilityOrFocus)
  window.addEventListener('blur', onVisibilityOrFocus)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)

  onSessionsListChanged()

  return () => {
    // DSH removes the Host route and its in-memory guards before deactivating the client.
    // Only a session switch or pagehide should send leave while the plugin is active.
    disposed = true
    unsubList()
    unsubStatus()
    unsubReady()
    unsubLayout()
    unsubForm()
    releaseBinding()
    resetClear()
    detachDomWatchers()
    clearDwellTimer()
    clearDisarmTimer()
    document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    window.removeEventListener('focus', onVisibilityOrFocus)
    window.removeEventListener('blur', onVisibilityOrFocus)
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pageshow', onPageShow)
  }
}
