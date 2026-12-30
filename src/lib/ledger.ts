/**
 * Host unread persistence ledger and native entry-clear guard.
 *
 * Pure coordination over a durable KV table and DSH's `SessionStatusService`
 * so every transition can be unit-tested without mounting Cordis.
 */

import type {
  GuardRequest,
  GuardStateResponse,
  PersistedUnreadRecord,
  UnreadConfig,
} from './protocol.js'

/** Minimal Host reading state shape matching `@deepseek-ai/dsh-client-ui-session-status`. */
export interface ReadStateSnapshot {
  readonly sessionId: string
  readonly completedTurn: number
  readonly failed: boolean
  readonly readTurn: number
  readonly manualUnread: boolean
}

export type ReadMarkAction =
  | { readonly type: 'unread' }
  | { readonly type: 'read'; readonly throughTurn: number }

export interface UnreadStore {
  entries(): Iterable<readonly [string, PersistedUnreadRecord]>
  get(sessionId: string): PersistedUnreadRecord | undefined
  put(sessionId: string, record: PersistedUnreadRecord): Promise<void>
  delete(sessionId: string): Promise<void>
}

export interface SessionStatusSink {
  mark(sessionId: string, action: ReadMarkAction): Promise<void>
}

export interface LedgerOptions {
  readonly store: UnreadStore
  readonly status: () => SessionStatusSink | undefined
  readonly getConfig: () => UnreadConfig
  readonly isSubagent: (sessionId: string) => boolean
  readonly now?: () => number
  readonly raceWindowMs?: number
  readonly onError?: (message: string, error: unknown) => void
}

const DEFAULT_RACE_WINDOW_MS = 1500

interface RecentClear {
  readonly record: PersistedUnreadRecord
  readonly at: number
}

function isStateUnread(state: ReadStateSnapshot): boolean {
  return state.manualUnread || state.completedTurn > state.readTurn
}

function sameStoredFacts(a: PersistedUnreadRecord | undefined, b: PersistedUnreadRecord): boolean {
  return a !== undefined
    && a.completedTurn === b.completedTurn
    && a.failed === b.failed
    && a.manual === b.manual
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

export function createUnreadLedger(options: LedgerOptions) {
  const now = options.now ?? (() => Date.now())
  const raceWindowMs = options.raceWindowMs ?? DEFAULT_RACE_WINDOW_MS
  const report = options.onError ?? (() => {})

  const latest = new Map<string, ReadStateSnapshot>()
  // turn/end can precede the corresponding status frame, even with persistence disabled.
  const pendingTurns = new Map<string, number>()
  const activeClients = new Map<string, Set<string>>()
  const pendingNativeClears = new Map<string, Set<string>>()
  const recentClears = new Map<string, RecentClear>()
  const guardPromoted = new Set<string>()
  const manualViewers = new Map<string, Set<string>>()
  const subagents = new Set<string>()
  let queue: Promise<void> = Promise.resolve()

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  function isSubagent(sessionId: string): boolean {
    if (subagents.has(sessionId)) return true
    if (options.isSubagent(sessionId)) {
      subagents.add(sessionId)
      return true
    }
    return false
  }

  function addClient(map: Map<string, Set<string>>, sessionId: string, clientId: string): void {
    let set = map.get(sessionId)
    if (set === undefined) {
      set = new Set()
      map.set(sessionId, set)
    }
    set.add(clientId)
  }

  function removeClient(map: Map<string, Set<string>>, sessionId: string, clientId: string): void {
    const set = map.get(sessionId)
    if (set === undefined) return
    set.delete(clientId)
    if (set.size === 0) map.delete(sessionId)
  }

  function suppressManualViewers(sessionId: string): void {
    const clients = activeClients.get(sessionId)
    if (clients === undefined || clients.size === 0) return
    let suppressed = manualViewers.get(sessionId)
    if (suppressed === undefined) {
      suppressed = new Set()
      manualViewers.set(sessionId, suppressed)
    }
    for (const clientId of clients) suppressed.add(clientId)
  }

  function consumeOnePendingClear(sessionId: string): boolean {
    const set = pendingNativeClears.get(sessionId)
    if (set === undefined || set.size === 0) return false
    const first = set.values().next().value
    if (first !== undefined) set.delete(first)
    if (set.size === 0) pendingNativeClears.delete(sessionId)
    return true
  }

  function pruneRecentClears(timestamp: number): void {
    for (const [id, entry] of recentClears) {
      if (timestamp - entry.at > raceWindowMs) recentClears.delete(id)
    }
  }

  async function saveRecord(sessionId: string, next: PersistedUnreadRecord): Promise<void> {
    if (!options.getConfig().persistUnread) return
    if (isSubagent(sessionId)) return
    const existing = options.store.get(sessionId)
    if (sameStoredFacts(existing, next)) return
    await options.store.put(sessionId, next)
  }

  async function deleteRecord(sessionId: string): Promise<void> {
    if (options.store.get(sessionId) === undefined) return
    await options.store.delete(sessionId)
  }

  async function markStatus(sessionId: string, action: ReadMarkAction): Promise<'ok' | 'not-found' | 'unavailable'> {
    const sink = options.status()
    if (sink === undefined) return 'unavailable'
    try {
      await sink.mark(sessionId, action)
      return 'ok'
    } catch (error) {
      const code = errorCode(error)
      if (code === 'session-status/not-found') return 'not-found'
      if (code === 'session-status/unavailable') return 'unavailable'
      report(`Failed to mark session ${sessionId} (${action.type})`, error)
      return 'unavailable'
    }
  }

  function onBaseline(items: readonly ReadStateSnapshot[]): Promise<void> {
    return enqueue(async () => {
      latest.clear()
      for (const item of items) {
        if (item.completedTurn >= (pendingTurns.get(item.sessionId) ?? 0)) pendingTurns.delete(item.sessionId)
        latest.set(item.sessionId, item)
      }
      const config = options.getConfig()
      if (!config.persistUnread) return

      // 1. Restore persisted unread reminders missing from the fresh Host memory table.
      const savedEntries = [...options.store.entries()]
      for (const [sessionId] of savedEntries) {
        if (isSubagent(sessionId)) {
          await deleteRecord(sessionId)
          continue
        }
        const live = latest.get(sessionId)
        if (live !== undefined && isStateUnread(live)) continue
        const outcome = await markStatus(sessionId, { type: 'unread' })
        if (outcome === 'not-found') {
          await deleteRecord(sessionId)
        } else if (outcome === 'ok') {
          guardPromoted.add(sessionId)
        }
      }

      // 2. Capture any already-unread sessions present in the baseline (e.g. plugin enabled mid-run).
      const ts = now()
      for (const item of items) {
        if (!isStateUnread(item) || isSubagent(item.sessionId)) continue
        const existing = options.store.get(item.sessionId)
        await saveRecord(item.sessionId, {
          completedTurn: Math.max(existing?.completedTurn ?? 0, item.completedTurn),
          failed: item.failed || (existing?.failed ?? false),
          manual: existing !== undefined ? existing.manual : item.manualUnread,
          updatedAt: ts,
        })
      }
    })
  }

  function onStatusChanged(state: ReadStateSnapshot): Promise<void> {
    return enqueue(async () => {
      const previous = latest.get(state.sessionId)
      const pending = pendingTurns.get(state.sessionId)
      if (state.completedTurn < Math.max(previous?.completedTurn ?? 0, pending ?? 0)) return
      pendingTurns.delete(state.sessionId)
      latest.set(state.sessionId, state)
      if (isSubagent(state.sessionId)) return

      const unread = isStateUnread(state)
      const wasUnread = previous !== undefined && isStateUnread(previous)
      const ts = now()
      pruneRecentClears(ts)

      if (unread) {
        recentClears.delete(state.sessionId)
        const existing = options.store.get(state.sessionId)
        const promoted = guardPromoted.has(state.sessionId)
        const newCompletion = state.completedTurn > (previous?.completedTurn ?? 0)
        const manual = existing !== undefined
          ? existing.manual || (state.manualUnread && !promoted && !wasUnread)
          : state.manualUnread && !promoted
        // A read -> unread transition while a client is viewing this Session is usually
        // the user's explicit "Mark as unread". Guard restorations and new completions
        // are Host-produced and must remain eligible for automatic read clearing.
        if (state.manualUnread
          && !wasUnread
          && !promoted
          && !newCompletion
          && activeClients.has(state.sessionId)) {
          suppressManualViewers(state.sessionId)
        }
        await saveRecord(state.sessionId, {
          completedTurn: Math.max(existing?.completedTurn ?? 0, state.completedTurn),
          failed: state.completedTurn > 0 ? state.failed : (existing?.failed ?? false),
          manual,
          updatedAt: ts,
        })
        return
      }

      // Transitioned to read (or stayed read).
      if (consumeOnePendingClear(state.sessionId)) {
        // Absorb the single native `acknowledge.ts` entry clear and keep the reminder alive.
        guardPromoted.add(state.sessionId)
        const outcome = await markStatus(state.sessionId, { type: 'unread' })
        if (outcome === 'not-found') {
          guardPromoted.delete(state.sessionId)
          await deleteRecord(state.sessionId)
        }
        return
      }

      // Genuine clear (manual "Mark as read" or read conditions satisfied).
      const saved = options.store.get(state.sessionId)
      if (saved !== undefined) {
        recentClears.set(state.sessionId, { record: saved, at: ts })
      } else if (wasUnread && previous !== undefined) {
        recentClears.set(state.sessionId, {
          record: {
            completedTurn: previous.completedTurn,
            failed: previous.failed,
            manual: previous.manualUnread && !guardPromoted.has(state.sessionId),
            updatedAt: ts,
          },
          at: ts,
        })
      }
      guardPromoted.delete(state.sessionId)
      manualViewers.delete(state.sessionId)
      await deleteRecord(state.sessionId)
    })
  }

  function onTurnEnd(sessionId: string, turn: number, failed: boolean, subagent: boolean): Promise<void> {
    if (subagent) {
      subagents.add(sessionId)
      return Promise.resolve()
    }
    return enqueue(async () => {
      if (turn > (latest.get(sessionId)?.completedTurn ?? 0)) {
        pendingTurns.set(sessionId, Math.max(turn, pendingTurns.get(sessionId) ?? 0))
      }
      recentClears.delete(sessionId)
      manualViewers.delete(sessionId)
      const existing = options.store.get(sessionId)
      await saveRecord(sessionId, {
        completedTurn: Math.max(existing?.completedTurn ?? 0, turn),
        failed,
        manual: existing?.manual ?? false,
        updatedAt: now(),
      })
      // If a client is already viewing this session, promote to `manualUnread` immediately
      // so native `UiSessionStatus` does not hide the dot via `id !== viewing` and native
      // `acknowledge` preserves it.
      if ((activeClients.get(sessionId)?.size ?? 0) > 0) {
        guardPromoted.add(sessionId)
        await markStatus(sessionId, { type: 'unread' })
      }
    })
  }

  function onUserReply(sessionId: string, subagent: boolean): Promise<void> {
    if (subagent) {
      subagents.add(sessionId)
      return Promise.resolve()
    }
    return enqueue(async () => {
      if (!options.getConfig().clearOnReply) return
      const live = latest.get(sessionId)
      const saved = options.store.get(sessionId)
      const shouldClear = saved !== undefined || (live !== undefined && isStateUnread(live))
      pendingNativeClears.delete(sessionId)
      recentClears.delete(sessionId)
      guardPromoted.delete(sessionId)
      if (!shouldClear) return
      manualViewers.delete(sessionId)
      await deleteRecord(sessionId)
      const throughTurn = Math.max(live?.completedTurn ?? 0, saved?.completedTurn ?? 0)
      await markStatus(sessionId, { type: 'read', throughTurn })
    })
  }

  function onGuardRequest(request: GuardRequest): Promise<'unavailable' | undefined> {
    return enqueue(async () => {
      const config = options.getConfig()
      const { sessionId, clientId } = request
      if (isSubagent(sessionId)) return

      switch (request.action) {
        case 'enter': {
          addClient(activeClients, sessionId, clientId)

          const ts = now()
          pruneRecentClears(ts)
          const live = latest.get(sessionId)
          const saved = options.store.get(sessionId)

          if (live !== undefined && live.manualUnread) {
            // Native `acknowledge.ts` keeps `entered = sessionId` when `manualUnread` is true
            // and will send one `{ type: 'read' }` after opening; arm a 1-shot guard.
            addClient(pendingNativeClears, sessionId, clientId)
            return
          }

          if (live !== undefined && live.completedTurn > live.readTurn) {
            // Natural unread: native `settleEntry()` already cleared `entered`, so promoting to
            // `manualUnread` now prevents `status.ts` from hiding it and lets `acknowledge` keep it.
            guardPromoted.add(sessionId)
            if (request.wasManualUnread) {
              addClient(pendingNativeClears, sessionId, clientId)
            }
            await markStatus(sessionId, { type: 'unread' })
            return
          }

          if (!request.wasUnread) return

          // Race recovery: native `acknowledge.ts` beat this HTTP request by a few milliseconds.
          const recent = recentClears.get(sessionId)
          if (recent !== undefined && ts - recent.at <= raceWindowMs) {
            recentClears.delete(sessionId)
            await saveRecord(sessionId, recent.record)
            guardPromoted.add(sessionId)
            await markStatus(sessionId, { type: 'unread' })
            return
          }

          // Startup race: store holds a persisted unread record that baseline hasn't marked yet.
          if (saved !== undefined && config.persistUnread) {
            guardPromoted.add(sessionId)
            addClient(pendingNativeClears, sessionId, clientId)
            await markStatus(sessionId, { type: 'unread' })
          }
          return
        }

        case 'disarm': {
          removeClient(pendingNativeClears, sessionId, clientId)
          return
        }

        case 'leave': {
          removeClient(pendingNativeClears, sessionId, clientId)
          removeClient(activeClients, sessionId, clientId)
          removeClient(manualViewers, sessionId, clientId)
          return
        }

        case 'clear': {
          if (manualViewers.get(sessionId)?.has(clientId) === true) return
          const live = latest.get(sessionId)
          const saved = options.store.get(sessionId)
          const pending = pendingTurns.get(sessionId)
          if (live === undefined && saved === undefined && pending === undefined) return
          const throughTurn = Math.max(live?.completedTurn ?? 0, saved?.completedTurn ?? 0, pending ?? 0)
          // Even a bounded native read drops manualUnread, so skip stale receipts entirely.
          if (request.throughTurn < throughTurn) return
          const outcome = await markStatus(sessionId, { type: 'read', throughTurn })
          if (outcome === 'unavailable') return outcome
          manualViewers.delete(sessionId)
          pendingNativeClears.delete(sessionId)
          recentClears.delete(sessionId)
          guardPromoted.delete(sessionId)
          await deleteRecord(sessionId)
          return
        }
      }
    })
  }

  function onConfigUpdated(): Promise<void> {
    return enqueue(async () => {
      const config = options.getConfig()
      if (config.persistUnread) {
        const ts = now()
        for (const [sessionId, item] of latest) {
          if (!isStateUnread(item) || isSubagent(sessionId)) continue
          const existing = options.store.get(sessionId)
          await saveRecord(sessionId, {
            completedTurn: Math.max(existing?.completedTurn ?? 0, item.completedTurn),
            failed: item.failed || (existing?.failed ?? false),
            manual: existing !== undefined ? existing.manual : item.manualUnread && !guardPromoted.has(sessionId),
            updatedAt: ts,
          })
        }
      }
    })
  }

  function snapshot(): GuardStateResponse {
    const unreadIds = [...options.store.entries()].map(([id]) => id)
    return { persistedCount: unreadIds.length, unreadIds }
  }

  function flush(): Promise<void> {
    return queue
  }

  return {
    onBaseline,
    onStatusChanged,
    onTurnEnd,
    onUserReply,
    onGuardRequest,
    onConfigUpdated,
    snapshot,
    flush,
  }
}

export type UnreadLedger = ReturnType<typeof createUnreadLedger>
