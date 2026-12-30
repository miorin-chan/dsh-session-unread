import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_CONFIG,
  DEFAULT_DWELL_SECONDS,
  clampDwellSeconds,
  hasViewingReadCondition,
  isPersistedUnreadRecord,
  normalizeConfig,
  parseDwellSeconds,
  parseGuardRequest,
  parsePersistedUnreadRecord,
} from '../lib/protocol.js'

test('default config uses 1s dwell with dwell, bottom, persistence, and reply clearing enabled', () => {
  assert.equal(DEFAULT_DWELL_SECONDS, 1)
  assert.deepEqual(DEFAULT_CONFIG, {
    persistUnread: true,
    requireDwell: true,
    dwellSeconds: 1,
    requireBottom: true,
    clearOnReply: true,
  })
})

test('parseDwellSeconds accepts integers in 1..300 and rejects invalid values', () => {
  assert.equal(parseDwellSeconds('1'), 1)
  assert.equal(parseDwellSeconds('3'), 3)
  assert.equal(parseDwellSeconds(' 300 '), 300)

  for (const invalid of ['', ' ', '0', '-1', '301', '5.5', '1e2', 'abc', '5s', 'Infinity']) {
    assert.equal(parseDwellSeconds(invalid), undefined, `expected ${JSON.stringify(invalid)} to be rejected`)
  }
})

test('clampDwellSeconds bounds finite values and falls back on non-finite input', () => {
  assert.equal(clampDwellSeconds(0), 1)
  assert.equal(clampDwellSeconds(12.6), 13)
  assert.equal(clampDwellSeconds(999), 300)
  assert.equal(clampDwellSeconds(Number.NaN), DEFAULT_CONFIG.dwellSeconds)
})

test('hasViewingReadCondition checks all four combinations of requireDwell and requireBottom', () => {
  assert.equal(hasViewingReadCondition({ requireDwell: true, requireBottom: true }), true)
  assert.equal(hasViewingReadCondition({ requireDwell: true, requireBottom: false }), true)
  assert.equal(hasViewingReadCondition({ requireDwell: false, requireBottom: true }), true)
  assert.equal(hasViewingReadCondition({ requireDwell: false, requireBottom: false }), false)
})

test('normalizeConfig falls back per field when partial or invalid', () => {
  assert.deepEqual(normalizeConfig(undefined), DEFAULT_CONFIG)
  assert.deepEqual(normalizeConfig({
    persistUnread: false,
    requireDwell: true,
    dwellSeconds: 12,
    requireBottom: false,
    clearOnReply: false,
  }), {
    persistUnread: false,
    requireDwell: true,
    dwellSeconds: 12,
    requireBottom: false,
    clearOnReply: false,
  })
  assert.deepEqual(normalizeConfig({
    requireDwell: 'yes' as never,
    requireBottom: 0 as never,
    dwellSeconds: 999,
  }), {
    persistUnread: true,
    requireDwell: DEFAULT_CONFIG.requireDwell,
    dwellSeconds: 300,
    requireBottom: DEFAULT_CONFIG.requireBottom,
    clearOnReply: true,
  })
})

test('persisted unread record validation pairs valid records with rejected inputs', () => {
  const valid = { completedTurn: 3, failed: true, manual: false, updatedAt: 1700000000000 }
  assert.equal(isPersistedUnreadRecord(valid), true)
  assert.deepEqual(parsePersistedUnreadRecord(valid), valid)

  for (const bad of [
    null,
    'text',
    { ...valid, completedTurn: -1 },
    { ...valid, completedTurn: 1.5 },
    { ...valid, failed: 'yes' },
    { ...valid, manual: 1 },
    { ...valid, updatedAt: -5 },
    { ...valid, updatedAt: Number.NaN },
  ]) {
    assert.equal(isPersistedUnreadRecord(bad), false)
    assert.throws(() => parsePersistedUnreadRecord(bad), TypeError)
  }
})

test('parseGuardRequest validates all actions and rejects malformed payloads', () => {
  assert.deepEqual(parseGuardRequest({
    action: 'enter',
    sessionId: 'sess-1',
    clientId: 'tab-1',
    wasUnread: true,
    wasManualUnread: false,
  }), {
    action: 'enter',
    sessionId: 'sess-1',
    clientId: 'tab-1',
    wasUnread: true,
    wasManualUnread: false,
  })
  assert.deepEqual(parseGuardRequest({ action: 'disarm', sessionId: 'sess-1', clientId: 'tab-1' }), {
    action: 'disarm',
    sessionId: 'sess-1',
    clientId: 'tab-1',
  })
  assert.deepEqual(parseGuardRequest({ action: 'leave', sessionId: 'sess-1', clientId: 'tab-1' }), {
    action: 'leave',
    sessionId: 'sess-1',
    clientId: 'tab-1',
  })
  assert.deepEqual(parseGuardRequest({ action: 'clear', sessionId: 'sess-1', clientId: 'tab-1' }), {
    action: 'clear',
    sessionId: 'sess-1',
    clientId: 'tab-1',
  })

  for (const bad of [
    null,
    {},
    { action: 'enter', sessionId: 'sess-1', clientId: 'tab-1', wasManualUnread: false },
    { action: 'enter', sessionId: ' sess-1 ', clientId: 'tab-1', wasUnread: true, wasManualUnread: false },
    { action: 'enter', sessionId: 'sess\0id', clientId: 'tab-1', wasUnread: true, wasManualUnread: false },
    { action: 'leave', sessionId: '', clientId: 'tab-1' },
    { action: 'unknown', sessionId: 'sess-1', clientId: 'tab-1' },
  ]) {
    assert.equal(parseGuardRequest(bad), undefined)
  }
})

test('clear turn bounds accept zero and reject malformed values without dropping the bound', () => {
  const clear = { action: 'clear', sessionId: 's', clientId: 'tab' }
  for (const throughTurn of [0, 1, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(parseGuardRequest({ ...clear, throughTurn }), { ...clear, throughTurn })
  }
  for (const throughTurn of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null, true]) {
    assert.equal(parseGuardRequest({ ...clear, throughTurn }), undefined)
  }
})
