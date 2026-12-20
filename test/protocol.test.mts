import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_CONFIG,
  clampDwellSeconds,
  isPersistedUnreadRecord,
  isReadRule,
  normalizeConfig,
  parseDwellSeconds,
  parseGuardRequest,
  parsePersistedUnreadRecord,
  ruleDefersNativeAck,
  ruleUsesBottom,
  ruleUsesDwell,
} from '../lib/protocol.js'

test('parseDwellSeconds accepts integers in 1..300 and rejects invalid values', () => {
  assert.equal(parseDwellSeconds('1'), 1)
  assert.equal(parseDwellSeconds('5'), 5)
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

test('rule helpers classify every read rule accurately', () => {
  assert.equal(isReadRule('bottom-and-dwell'), true)
  assert.equal(isReadRule('unknown'), false)

  assert.equal(ruleUsesBottom('bottom-and-dwell'), true)
  assert.equal(ruleUsesBottom('bottom-or-dwell'), true)
  assert.equal(ruleUsesBottom('bottom'), true)
  assert.equal(ruleUsesBottom('dwell'), false)
  assert.equal(ruleUsesBottom('manual'), false)
  assert.equal(ruleUsesBottom('immediate'), false)

  assert.equal(ruleUsesDwell('bottom-and-dwell'), true)
  assert.equal(ruleUsesDwell('bottom-or-dwell'), true)
  assert.equal(ruleUsesDwell('dwell'), true)
  assert.equal(ruleUsesDwell('bottom'), false)
  assert.equal(ruleUsesDwell('manual'), false)
  assert.equal(ruleUsesDwell('immediate'), false)

  assert.equal(ruleDefersNativeAck('immediate'), false)
  assert.equal(ruleDefersNativeAck('manual'), true)
  assert.equal(ruleDefersNativeAck('bottom'), true)
})

test('normalizeConfig falls back per field when partial or invalid', () => {
  assert.deepEqual(normalizeConfig(undefined), DEFAULT_CONFIG)
  assert.deepEqual(normalizeConfig({
    persistUnread: false,
    readRule: 'dwell',
    dwellSeconds: 12,
    clearOnReply: false,
  }), {
    persistUnread: false,
    readRule: 'dwell',
    dwellSeconds: 12,
    clearOnReply: false,
  })
  assert.deepEqual(normalizeConfig({
    readRule: 'invalid' as never,
    dwellSeconds: 999,
  }), {
    persistUnread: true,
    readRule: DEFAULT_CONFIG.readRule,
    dwellSeconds: 300,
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
