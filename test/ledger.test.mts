import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUnreadLedger, type ReadMarkAction, type ReadStateSnapshot, type UnreadStore } from '../lib/ledger.js'
import { DEFAULT_CONFIG, type PersistedUnreadRecord, type UnreadConfig } from '../lib/protocol.js'

function createHarness(initial: Record<string, PersistedUnreadRecord> = {}, configInit: Partial<UnreadConfig> = {}) {
  const data = new Map<string, PersistedUnreadRecord>(Object.entries(initial))
  const marks: Array<{ sessionId: string; action: ReadMarkAction }> = []
  const missing = new Set<string>()
  const subagents = new Set<string>()
  let config: UnreadConfig = { ...DEFAULT_CONFIG, ...configInit }
  let clock = 10_000
  let puts = 0
  let deletes = 0

  const store: UnreadStore = {
    entries: () => [...data.entries()],
    get: id => data.get(id),
    put: async (id, record) => {
      puts += 1
      data.set(id, record)
    },
    delete: async (id) => {
      deletes += 1
      data.delete(id)
    },
  }

  const ledger = createUnreadLedger({
    store,
    status: () => ({
      mark: async (sessionId, action) => {
        if (missing.has(sessionId)) {
          throw Object.assign(new Error('not found'), { code: 'session-status/not-found' })
        }
        marks.push({ sessionId, action })
      },
    }),
    getConfig: () => config,
    isSubagent: id => subagents.has(id),
    now: () => clock,
  })

  return {
    ledger,
    data,
    marks,
    missing,
    subagents,
    get puts() { return puts },
    get deletes() { return deletes },
    setConfig(patch: Partial<UnreadConfig>) { config = { ...config, ...patch } },
    advance(ms: number) { clock += ms },
  }
}

test('onBaseline restores persisted unread sessions, prunes missing ones, and captures live unread', async () => {
  const h = createHarness({
    's-restored': { completedTurn: 4, failed: false, manual: false, updatedAt: 100 },
    's-deleted': { completedTurn: 2, failed: true, manual: false, updatedAt: 200 },
    's-already-live': { completedTurn: 1, failed: false, manual: true, updatedAt: 300 },
  })
  h.missing.add('s-deleted')

  const baseline: ReadStateSnapshot[] = [
    { sessionId: 's-already-live', completedTurn: 1, failed: false, readTurn: 0, manualUnread: true },
    { sessionId: 's-new-live', completedTurn: 3, failed: true, readTurn: 2, manualUnread: false },
  ]
  await h.ledger.onBaseline(baseline)

  assert.deepEqual(h.marks, [
    { sessionId: 's-restored', action: { type: 'unread' } },
  ])
  assert.equal(h.data.has('s-deleted'), false, 'deleted session is pruned from durable store')
  assert.equal(h.data.has('s-restored'), true)
  assert.deepEqual(h.data.get('s-new-live'), {
    completedTurn: 3,
    failed: true,
    manual: false,
    updatedAt: 10_000,
  })
})

test('deduplicates identical writes to avoid SSD write amplification', async () => {
  const h = createHarness()
  await h.ledger.onTurnEnd('s1', 2, false, false)
  assert.equal(h.puts, 1)

  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 2,
    failed: false,
    readTurn: 1,
    manualUnread: false,
  })
  assert.equal(h.puts, 1, 'identical facts do not trigger a second durable write')
})

test('natural unread enter promotes to manualUnread without arming pending clear', async () => {
  const h = createHarness()
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 5,
    failed: true,
    readTurn: 4,
    manualUnread: false,
  })

  await h.ledger.onGuardRequest({
    action: 'enter',
    sessionId: 's1',
    clientId: 'tab-1',
    wasUnread: true,
    wasManualUnread: false,
  })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'unread' } }])

  // Now simulate explicit manual "Mark as read" immediately afterward: must clear right away.
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 5,
    failed: true,
    readTurn: 5,
    manualUnread: false,
  })
  assert.equal(h.marks.length, 1, 'manual mark-as-read is not reverted')
  assert.equal(h.data.has('s1'), false)
})

test('restored/manual unread enter absorbs exactly one native clear and lets subsequent manual read succeed', async () => {
  const h = createHarness({
    s1: { completedTurn: 0, failed: false, manual: true, updatedAt: 500 },
  })
  await h.ledger.onBaseline([
    { sessionId: 's1', completedTurn: 0, failed: false, readTurn: 0, manualUnread: true },
  ])
  h.marks.length = 0

  await h.ledger.onGuardRequest({
    action: 'enter',
    sessionId: 's1',
    clientId: 'tab-1',
    wasUnread: true,
    wasManualUnread: true,
  })

  // First clear comes from native acknowledge.ts on entry: absorbed & re-marked unread.
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 0,
    failed: false,
    readTurn: 0,
    manualUnread: false,
  })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'unread' } }])
  assert.equal(h.data.has('s1'), true, 'persisted record is retained when absorbing native entry clear')

  // Host echoes back unread.
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 0,
    failed: false,
    readTurn: 0,
    manualUnread: true,
  })

  // Second clear comes from user clicking "Mark as read": succeeds and deletes store record.
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 0,
    failed: false,
    readTurn: 0,
    manualUnread: false,
  })
  assert.equal(h.marks.length, 1)
  assert.equal(h.data.has('s1'), false)
})

test('race recovery resurrects unread only when wasUnread is true, never after prior manual read', async () => {
  const h = createHarness({
    s1: { completedTurn: 3, failed: false, manual: false, updatedAt: 100 },
    s2: { completedTurn: 4, failed: false, manual: false, updatedAt: 100 },
  })
  await h.ledger.onBaseline([
    { sessionId: 's1', completedTurn: 3, failed: false, readTurn: 2, manualUnread: false },
    { sessionId: 's2', completedTurn: 4, failed: false, readTurn: 3, manualUnread: false },
  ])
  h.marks.length = 0

  // Native acknowledge beat HTTP enter for s1.
  await h.ledger.onStatusChanged({ sessionId: 's1', completedTurn: 3, failed: false, readTurn: 3, manualUnread: false })
  h.advance(20)
  await h.ledger.onGuardRequest({ action: 'enter', sessionId: 's1', clientId: 'tab-1', wasUnread: true, wasManualUnread: false })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'unread' } }])
  assert.equal(h.data.has('s1'), true)

  // User manually marked s2 read in sidebar, then clicked s2 300ms later (wasUnread: false).
  h.marks.length = 0
  await h.ledger.onStatusChanged({ sessionId: 's2', completedTurn: 4, failed: false, readTurn: 4, manualUnread: false })
  h.advance(300)
  await h.ledger.onGuardRequest({ action: 'enter', sessionId: 's2', clientId: 'tab-1', wasUnread: false, wasManualUnread: false })
  assert.deepEqual(h.marks, [], 'intentionally read session must not resurrect on subsequent click')
  assert.equal(h.data.has('s2'), false)
})

test('turn/end on actively viewed session immediately promotes to manualUnread so dot stays visible', async () => {
  const h = createHarness()
  await h.ledger.onGuardRequest({ action: 'enter', sessionId: 's1', clientId: 'tab-1', wasUnread: false, wasManualUnread: false })
  await h.ledger.onTurnEnd('s1', 7, true, false)

  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'unread' } }])
  assert.deepEqual(h.data.get('s1'), { completedTurn: 7, failed: true, manual: false, updatedAt: 10_000 })

  // After client leaves, a subsequent turn/end no longer promotes prematurely.
  h.marks.length = 0
  await h.ledger.onGuardRequest({ action: 'leave', sessionId: 's1', clientId: 'tab-1' })
  await h.ledger.onTurnEnd('s1', 8, false, false)
  assert.deepEqual(h.marks, [])
})

for (const delayed of [false, true]) {
  test(`turn 1 receipt arriving ${delayed ? 'after' : 'before'} turn 2 leaves turn 2 unread`, async () => {
    const h = createHarness()
    const client = { sessionId: 's1', clientId: 'tab-1' }
    const first = { sessionId: 's1', completedTurn: 1, failed: false, readTurn: 0, manualUnread: false }
    await h.ledger.onStatusChanged(first)
    await h.ledger.onGuardRequest({ ...client, action: 'enter', wasUnread: true, wasManualUnread: false })
    const receipt = { ...client, action: 'clear', throughTurn: 1 } as const
    h.marks.length = 0
    if (!delayed) {
      await h.ledger.onGuardRequest(receipt)
      assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 1 } }])
      assert.equal(h.data.size, 0)
    }
    await h.ledger.onTurnEnd('s1', 2, true, false)
    if (delayed) {
      await h.ledger.onGuardRequest(receipt)
    } else {
      // The status stream can echo the first read after the next turn/end event.
      await h.ledger.onStatusChanged({ ...first, readTurn: 1 })
    }
    assert.deepEqual(h.data.get('s1'), { completedTurn: 2, failed: true, manual: false, updatedAt: 10_000 })
    assert.deepEqual(h.marks.at(-1), { sessionId: 's1', action: { type: 'unread' } })
    await h.ledger.onStatusChanged({ ...first, completedTurn: 2, failed: true, manualUnread: true })
    await h.ledger.onGuardRequest({ ...receipt, throughTurn: 2 })
    assert.deepEqual(h.marks.at(-1), { sessionId: 's1', action: { type: 'read', throughTurn: 2 } })
    assert.equal(h.data.size, 0)
  })
}

test('without persistence, both turn/end and the status stream bound late receipts', async () => {
  const h = createHarness({}, { persistUnread: false })
  const receipt = { action: 'clear', sessionId: 's1', clientId: 'tab-1', throughTurn: 1 } as const
  await h.ledger.onBaseline([{ sessionId: 's1', completedTurn: 1, failed: false, readTurn: 0, manualUnread: false }])
  await h.ledger.onTurnEnd('s1', 2, false, false)
  await h.ledger.onGuardRequest(receipt)
  await h.ledger.onStatusChanged({ sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: true })
  await h.ledger.onGuardRequest(receipt)
  assert.deepEqual(h.marks, [])
  await h.ledger.onGuardRequest({ ...receipt, throughTurn: 2 })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 2 } }])
})

test('a receipt without an observed completion can clear only a turn-zero reminder', async () => {
  const h = createHarness({
    restored: { completedTurn: 3, failed: false, manual: false, updatedAt: 100 },
  })
  await h.ledger.onBaseline([{ sessionId: 'manual', completedTurn: 0, failed: false, readTurn: 0, manualUnread: true }])
  h.marks.length = 0
  const receipt = { action: 'clear', clientId: 'tab-1', throughTurn: 0 } as const
  await h.ledger.onGuardRequest({ ...receipt, sessionId: 'restored' })
  await h.ledger.onGuardRequest({ ...receipt, sessionId: 'manual' })
  assert.deepEqual(h.marks, [{ sessionId: 'manual', action: { type: 'read', throughTurn: 0 } }])
  assert.deepEqual([...h.data.keys()], ['restored'])
})

test('a lost enter cannot let a same-turn retry erase a later manual mark', async () => {
  const h = createHarness()
  const client = { sessionId: 's1', clientId: 'offline' }
  const read = { sessionId: 's1', completedTurn: 2, readTurn: 2, failed: false, manualUnread: false }
  await h.ledger.onBaseline([read])
  // Neither enter nor the initial clear reached the Host before the user marked unread.
  await h.ledger.onStatusChanged({ ...read, manualUnread: true })
  const retry = { ...client, action: 'clear', throughTurn: 2 } as const
  assert.equal(await h.ledger.onGuardRequest(retry), undefined)
  assert.deepEqual(h.marks, [])
  assert.equal(h.data.get('s1')?.manual, true)

  const enter = { ...client, action: 'enter', wasUnread: true, wasManualUnread: false } as const
  await h.ledger.onGuardRequest({ ...enter, clientId: 'other' })
  await h.ledger.onGuardRequest(retry)
  assert.deepEqual(h.marks, [], 'an unrelated viewer does not authorize the retry')
  await h.ledger.onGuardRequest({ ...client, action: 'enter', wasUnread: false, wasManualUnread: false })
  await h.ledger.onGuardRequest(enter)
  await h.ledger.onGuardRequest(retry)
  assert.deepEqual(h.marks, [], 'a delayed or duplicate enter cannot make this visit eligible')
  await h.ledger.onGuardRequest({ ...client, action: 'leave' })
  await h.ledger.onGuardRequest(enter)
  await h.ledger.onGuardRequest(retry)
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 2 } }])
  assert.equal(h.data.size, 0)
})

test('a first manual mark on a cold session survives automatic clearing during the current visit', async () => {
  const h = createHarness()
  const client = { sessionId: 'cold', clientId: 'tab-1' }
  await h.ledger.onGuardRequest({ ...client, action: 'enter', wasUnread: false, wasManualUnread: false })
  await h.ledger.onStatusChanged({ sessionId: 'cold', completedTurn: 0, failed: false, readTurn: 0, manualUnread: true })
  await h.ledger.onGuardRequest({ ...client, action: 'clear', throughTurn: 0 })
  assert.deepEqual(h.marks, [])
  assert.equal(h.data.has('cold'), true)
})

test('manual unread while viewing is held until leaving, replying, or a new turn ends', async () => {
  const h = createHarness()
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 2,
    failed: false,
    readTurn: 2,
    manualUnread: false,
  })
  await h.ledger.onGuardRequest({
    action: 'enter',
    sessionId: 's1',
    clientId: 'tab-1',
    wasUnread: false,
    wasManualUnread: false,
  })

  // User marks the currently viewed Session unread while read conditions are already met.
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 2,
    failed: false,
    readTurn: 2,
    manualUnread: true,
  })
  h.marks.length = 0
  await h.ledger.onGuardRequest({ action: 'clear', sessionId: 's1', clientId: 'tab-1', throughTurn: 2 })
  assert.deepEqual(h.marks, [], 'automatic clear must not consume a manual unread mark')
  assert.equal(h.data.has('s1'), true)

  // Leaving and re-entering makes the reminder eligible for automatic clearing again.
  await h.ledger.onGuardRequest({ action: 'leave', sessionId: 's1', clientId: 'tab-1' })
  await h.ledger.onGuardRequest({
    action: 'enter',
    sessionId: 's1',
    clientId: 'tab-1',
    wasUnread: true,
    wasManualUnread: true,
  })
  await h.ledger.onGuardRequest({ action: 'clear', sessionId: 's1', clientId: 'tab-1', throughTurn: 2 })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 2 } }])
  assert.equal(h.data.has('s1'), false)
})

test('host-produced guard re-mark after read is not treated as a manual viewer mark', async () => {
  const h = createHarness({
    s1: { completedTurn: 3, failed: false, manual: false, updatedAt: 100 },
  })
  await h.ledger.onBaseline([
    { sessionId: 's1', completedTurn: 3, failed: false, readTurn: 2, manualUnread: false },
  ])
  h.marks.length = 0

  // Native acknowledge beats the HTTP enter, then the delayed enter recovers the reminder.
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 3,
    failed: false,
    readTurn: 3,
    manualUnread: false,
  })
  h.advance(700)
  await h.ledger.onGuardRequest({
    action: 'enter',
    sessionId: 's1',
    clientId: 'tab-1',
    wasUnread: true,
    wasManualUnread: false,
  })
  await h.ledger.onStatusChanged({
    sessionId: 's1',
    completedTurn: 3,
    failed: false,
    readTurn: 3,
    manualUnread: true,
  })

  h.marks.length = 0
  await h.ledger.onGuardRequest({ action: 'clear', sessionId: 's1', clientId: 'tab-1', throughTurn: 3 })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 3 } }])
  assert.equal(h.data.has('s1'), false)
})

test('clear request and user reply honor clearOnReply and disarm pending guards', async () => {
  const h = createHarness({
    s1: { completedTurn: 5, failed: false, manual: false, updatedAt: 100 },
    s2: { completedTurn: 2, failed: false, manual: true, updatedAt: 100 },
  })
  await h.ledger.onBaseline([
    { sessionId: 's1', completedTurn: 5, failed: false, readTurn: 4, manualUnread: true },
    { sessionId: 's2', completedTurn: 2, failed: false, readTurn: 2, manualUnread: true },
  ])
  h.marks.length = 0

  await h.ledger.onGuardRequest({ action: 'clear', sessionId: 's1', clientId: 'tab-1', throughTurn: 5 })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 5 } }])
  assert.equal(h.data.has('s1'), false)

  h.marks.length = 0
  h.setConfig({ clearOnReply: false })
  await h.ledger.onUserReply('s2', false)
  assert.deepEqual(h.marks, [], 'clearOnReply=false keeps unread mark on reply')
  assert.equal(h.data.has('s2'), true)

  h.setConfig({ clearOnReply: true })
  await h.ledger.onUserReply('s2', false)
  assert.deepEqual(h.marks, [{ sessionId: 's2', action: { type: 'read', throughTurn: 2 } }])
  assert.equal(h.data.has('s2'), false)
})

test('subagent sessions are excluded from persistence and guard marks', async () => {
  const h = createHarness()
  h.subagents.add('sub-1')
  await h.ledger.onTurnEnd('sub-1', 1, false, true)
  await h.ledger.onStatusChanged({ sessionId: 'sub-1', completedTurn: 1, failed: false, readTurn: 0, manualUnread: true })
  assert.equal(h.data.has('sub-1'), false)
  assert.deepEqual(h.marks, [])
})

test('manual-viewing mode still protects entry clear while allowing reply and manual read', async () => {
  const h = createHarness({}, { requireDwell: false, requireBottom: false, clearOnReply: true, persistUnread: true })
  await h.ledger.onTurnEnd('s1', 3, false, false)
  assert.equal(h.data.has('s1'), true)

  await h.ledger.onStatusChanged({ sessionId: 's1', completedTurn: 3, failed: false, readTurn: 2, manualUnread: false })
  await h.ledger.onGuardRequest({ action: 'enter', sessionId: 's1', clientId: 'tab-1', wasUnread: true, wasManualUnread: false })
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'unread' } }])
  assert.equal(h.data.has('s1'), true)

  // Sending a reply clears unread and removes the persisted record.
  h.marks.length = 0
  await h.ledger.onUserReply('s1', false)
  assert.deepEqual(h.marks, [{ sessionId: 's1', action: { type: 'read', throughTurn: 3 } }])
  assert.equal(h.data.has('s1'), false)

  // Explicit manual read on another unread session clears immediately.
  await h.ledger.onStatusChanged({ sessionId: 's2', completedTurn: 1, failed: false, readTurn: 0, manualUnread: true })
  assert.equal(h.data.has('s2'), true)
  h.marks.length = 0
  await h.ledger.onStatusChanged({ sessionId: 's2', completedTurn: 1, failed: false, readTurn: 1, manualUnread: false })
  assert.deepEqual(h.marks, [])
  assert.equal(h.data.has('s2'), false)
})

test('enabling persistUnread snapshots currently live unread sessions', async () => {
  const h = createHarness({}, { persistUnread: false })
  await h.ledger.onBaseline([
    { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false },
  ])
  assert.equal(h.data.size, 0)

  h.setConfig({ persistUnread: true })
  await h.ledger.onConfigUpdated()
  assert.equal(h.data.has('s1'), true)
})
