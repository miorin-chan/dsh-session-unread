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
import {
  GUARD_ENDPOINT,
  normalizeConfig,
  ruleDefersNativeAck,
  ruleUsesBottom,
  ruleUsesDwell,
  type GuardRequest,
  type UnreadConfig,
} from '../lib/protocol.js'
import { ReadConditionTracker, isBottomReached, type ScrollGeometry } from '../lib/read-tracker.js'

const DISARM_SETTLE_MS = 600
const TURN_END_GRACE_MS = 1200

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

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
    // A view overlay (e.g. Trajectory) takes over the scroll area without showing the Chat transcript.
    if (scroller.querySelector('[data-conversation-composer-overlay]') !== null) continue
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

export function installReadObserver(ctx: Context, form: ConfigForm<UnreadConfig>): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}

  const clientId = createClientId()
  const tracker = new ReadConditionTracker()
  const knownUnread = new Set<string>()

  let disposed = false
  let selectedId: SessionId | undefined
  let binding: SessionBinding | undefined
  let releaseBinding = (): void => {}
  let observedMaxTurn = 0
  let lastTurnEndAt = 0
  let currentWasUnread = false
  let clearingInFlight = false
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

  function postGuard(request: GuardRequest, keepalive = false): void {
    if (disposed && !keepalive) return
    void fetch(GUARD_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      keepalive,
    }).catch(() => {})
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
    const rule = config.readRule
    const unread = isSessionUnread(selectedId)
    const needsTracking = unread
      && ruleDefersNativeAck(rule)
      && (ruleUsesBottom(rule) || ruleUsesDwell(rule))
      && !tracker.isSuppressed

    if (!needsTracking) {
      detachDomWatchers()
      tracker.update({ viewing: false, atBottom: false, now: Date.now() })
      return
    }

    ensureMutationObserver(true)
    const attached = ensureDomAttached()
    const inConversation = ctx.layout.panelInfo.getSnapshot().activePanelId === null
    const open = binding?.session.getSnapshot().openState === 'open'
    const viewing = isWindowFocusedAndVisible() && inConversation && open && attached && layoutSettled
    const atBottom = viewing && attachedScroller !== null && isBottomReached(readScrollGeometry(attachedScroller))
    const now = Date.now()

    tracker.update({ viewing, atBottom, now })
    const result = tracker.evaluate(rule, config.dwellSeconds, now)

    if (result.satisfied) {
      if (clearingInFlight) return
      const target = selectedId
      clearingInFlight = true
      disarmArmed = false
      clearDisarmTimer()
      detachDomWatchers()
      postGuard({ action: 'clear', sessionId: target, clientId })
      return
    }

    if (result.remainingMs !== null) {
      dwellTimer = window.setTimeout(() => {
        dwellTimer = undefined
        evaluateNow()
      }, Math.max(16, result.remainingMs + 16))
    }
  }

  function syncKnownUnreadAndDetectManualMark(): void {
    const snapshot = ctx.uiSession.sessionStatus.getSnapshot()
    const prevKnown = new Set(knownUnread)
    knownUnread.clear()
    for (const [id, status] of snapshot) {
      if (status.completionUnread) knownUnread.add(id)
    }

    if (selectedId === undefined) {
      currentWasUnread = false
      clearingInFlight = false
      return
    }

    const nowUnread = knownUnread.has(selectedId)
    if (!nowUnread) {
      clearingInFlight = false
    } else if (!currentWasUnread && !prevKnown.has(selectedId)) {
      // Transitioned read -> unread while this session was already open.
      // If no turn just ended on this session, treat it as an explicit manual "Mark as unread"
      // and keep it until the user leaves and revisits this session.
      const now = Date.now()
      const fromTurnEnd = now - lastTurnEndAt <= TURN_END_GRACE_MS
      if (!fromTurnEnd && !disarmArmed) {
        tracker.suppressUntilLeave()
      }
    }
    currentWasUnread = nowUnread
    maybeScheduleDisarm()
    evaluateNow()
  }

  function onBindingEvents(): void {
    if (selectedId === undefined || binding === undefined) return
    const nextMaxTurn = latestEndedTurn(binding)
    if (nextMaxTurn > observedMaxTurn) {
      observedMaxTurn = nextMaxTurn
      lastTurnEndAt = Date.now()
      clearingInFlight = false
      tracker.resetDwell(lastTurnEndAt)
    }
    maybeScheduleDisarm()
    evaluateNow()
  }

  function onSessionsListChanged(): void {
    const list = ctx.sessions.list.getSnapshot()
    const nextId = (Object.values(list.byId) as readonly SessionSummary[])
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
      clearingInFlight = false
      tracker.resetSession()

      if (previousId !== undefined) {
        postGuard({ action: 'leave', sessionId: previousId, clientId })
      }

      selectedId = nextId
      binding = nextBinding
      observedMaxTurn = latestEndedTurn(nextBinding)
      lastTurnEndAt = 0

      if (nextId !== undefined) {
        const ready = ctx.uiSession.sessionStatus.readingReady.getSnapshot()
        const currentlyUnread = knownUnread.has(nextId) || isSessionUnread(nextId)
        const wasUnread = !ready || currentlyUnread
        currentWasUnread = currentlyUnread
        if (wasUnread && ruleDefersNativeAck(currentConfig().readRule)) {
          disarmArmed = true
        }
        postGuard({
          action: 'enter',
          sessionId: nextId,
          clientId,
          wasUnread,
          wasManualUnread: false,
        })
      } else {
        currentWasUnread = false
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
      observedMaxTurn = latestEndedTurn(nextBinding)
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
    if (selectedId !== undefined) {
      postGuard({ action: 'leave', sessionId: selectedId, clientId }, true)
    }
  }

  // Seed initial unread snapshot before observing selection.
  for (const [id, status] of ctx.uiSession.sessionStatus.getSnapshot()) {
    if (status.completionUnread) knownUnread.add(id)
  }

  const unsubList = ctx.sessions.list.subscribe(onSessionsListChanged)
  const unsubStatus = ctx.uiSession.sessionStatus.subscribe(syncKnownUnreadAndDetectManualMark)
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

  onSessionsListChanged()

  return () => {
    disposed = true
    if (selectedId !== undefined) {
      postGuard({ action: 'leave', sessionId: selectedId, clientId }, true)
    }
    unsubList()
    unsubStatus()
    unsubReady()
    unsubLayout()
    unsubForm()
    releaseBinding()
    detachDomWatchers()
    clearDwellTimer()
    clearDisarmTimer()
    document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    window.removeEventListener('focus', onVisibilityOrFocus)
    window.removeEventListener('blur', onVisibilityOrFocus)
    window.removeEventListener('pagehide', onPageHide)
  }
}
