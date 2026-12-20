import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReadConditionTracker, isBottomReached } from '../lib/read-tracker.js'

test('isBottomReached checks floor with 24px tolerance and subtracts fold spacer height', () => {
  assert.equal(isBottomReached({ scrollTop: 0, clientHeight: 0, scrollHeight: 500, spacerHeight: 0 }), false)
  assert.equal(isBottomReached({ scrollTop: 0, clientHeight: 600, scrollHeight: 400, spacerHeight: 0 }), true)
  assert.equal(isBottomReached({ scrollTop: 400, clientHeight: 600, scrollHeight: 1000, spacerHeight: 0 }), true)
  assert.equal(isBottomReached({ scrollTop: 376, clientHeight: 600, scrollHeight: 1000, spacerHeight: 0 }), true)
  assert.equal(isBottomReached({ scrollTop: 375, clientHeight: 600, scrollHeight: 1000, spacerHeight: 0 }), false)

  // With a 200px fold spacer, true content height is 1000 - 200 = 800, floor is 200.
  assert.equal(isBottomReached({ scrollTop: 190, clientHeight: 600, scrollHeight: 1000, spacerHeight: 200 }), true)
  assert.equal(isBottomReached({ scrollTop: 150, clientHeight: 600, scrollHeight: 1000, spacerHeight: 200 }), false)
})

test('bottom condition is checked only after dwell is met and never latches early contact', () => {
  const tracker = new ReadConditionTracker()
  const conditions = { requireDwell: true, dwellSeconds: 3, requireBottom: true }

  // Opens at bottom at t=1000: not satisfied until 3s have elapsed.
  tracker.update({ viewing: true, atBottom: true, now: 1000 })
  assert.deepEqual(tracker.evaluate(conditions, 1000), { satisfied: false, remainingMs: 3000 })

  // User scrolls up at t=2000: early bottom contact is not latched, dwell continues.
  tracker.update({ viewing: true, atBottom: false, now: 2000 })
  assert.deepEqual(tracker.evaluate(conditions, 4500), { satisfied: false, remainingMs: null })

  // Touching bottom after dwell is already met satisfies immediately.
  tracker.update({ viewing: true, atBottom: true, now: 5000 })
  assert.deepEqual(tracker.evaluate(conditions, 5000), { satisfied: true, remainingMs: null })

  // A short or bottom-parked chat that remains at bottom satisfies once 3s elapses.
  tracker.resetSession()
  tracker.update({ viewing: true, atBottom: true, now: 1000 })
  assert.deepEqual(tracker.evaluate(conditions, 3999), { satisfied: false, remainingMs: 1 })
  assert.deepEqual(tracker.evaluate(conditions, 4000), { satisfied: true, remainingMs: null })
})

test('continuous dwell resets to zero when focus, visibility, or panel coverage breaks', () => {
  const tracker = new ReadConditionTracker()
  const dwellOnly = { requireDwell: true, dwellSeconds: 3, requireBottom: false }
  tracker.update({ viewing: true, atBottom: false, now: 1000 })
  assert.deepEqual(tracker.evaluate(dwellOnly, 2500), { satisfied: false, remainingMs: 1500 })

  // Window blurs at t=2800.
  tracker.update({ viewing: false, atBottom: false, now: 2800 })
  assert.deepEqual(tracker.evaluate(dwellOnly, 2800), { satisfied: false, remainingMs: null })

  // Returns at t=4000: needs a fresh full 3s (until t=7000).
  tracker.update({ viewing: true, atBottom: false, now: 4000 })
  assert.deepEqual(tracker.evaluate(dwellOnly, 6500), { satisfied: false, remainingMs: 500 })
  assert.deepEqual(tracker.evaluate(dwellOnly, 7000), { satisfied: true, remainingMs: null })
})

test('dwell-only, bottom-only, and no-viewing-condition modes evaluate accurately', () => {
  const tracker = new ReadConditionTracker()
  const dwellOnly = { requireDwell: true, dwellSeconds: 3, requireBottom: false }
  const bottomOnly = { requireDwell: false, dwellSeconds: 3, requireBottom: true }
  const neither = { requireDwell: false, dwellSeconds: 3, requireBottom: false }

  tracker.update({ viewing: true, atBottom: false, now: 0 })
  assert.deepEqual(tracker.evaluate(dwellOnly, 3000), { satisfied: true, remainingMs: null })
  assert.deepEqual(tracker.evaluate(bottomOnly, 0), { satisfied: false, remainingMs: null })
  assert.deepEqual(tracker.evaluate(neither, 99_000), { satisfied: false, remainingMs: null })

  tracker.update({ viewing: true, atBottom: true, now: 500 })
  assert.deepEqual(tracker.evaluate(bottomOnly, 500), { satisfied: true, remainingMs: null })
  assert.deepEqual(tracker.evaluate(neither, 99_000), { satisfied: false, remainingMs: null })
})

test('resetDwell and suppressUntilLeave behave as specified', () => {
  const tracker = new ReadConditionTracker()
  const dwellOnly = { requireDwell: true, dwellSeconds: 3, requireBottom: false }
  const bottomOnly = { requireDwell: false, dwellSeconds: 3, requireBottom: true }

  tracker.update({ viewing: true, atBottom: true, now: 0 })

  // A new turn completing while viewing restarts the dwell clock.
  tracker.resetDwell(5000)
  assert.deepEqual(tracker.evaluate(dwellOnly, 6500), { satisfied: false, remainingMs: 1500 })
  assert.deepEqual(tracker.evaluate(dwellOnly, 8000), { satisfied: true, remainingMs: null })

  // Manual "Mark as unread" while already viewing suppresses auto-read until leaving the session.
  tracker.suppressUntilLeave()
  tracker.update({ viewing: true, atBottom: true, now: 12_000 })
  assert.deepEqual(tracker.evaluate(bottomOnly, 12_000), { satisfied: false, remainingMs: null })
  assert.deepEqual(tracker.evaluate(dwellOnly, 99_000), { satisfied: false, remainingMs: null })

  tracker.resetSession()
  tracker.update({ viewing: true, atBottom: true, now: 20_000 })
  assert.deepEqual(tracker.evaluate(bottomOnly, 20_000), { satisfied: true, remainingMs: null })
})
