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

test('bottom-and-dwell requires both continuous viewing duration and reaching bottom', () => {
  const tracker = new ReadConditionTracker()

  // Opens at bottom at t=1000: not satisfied until 5s have elapsed.
  tracker.update({ viewing: true, atBottom: true, now: 1000 })
  assert.deepEqual(tracker.evaluate('bottom-and-dwell', 5, 1000), { satisfied: false, remainingMs: 5000 })

  // User scrolls up at t=2000 to read from top: dwell continues while viewing stays true.
  tracker.update({ viewing: true, atBottom: false, now: 2000 })
  assert.deepEqual(tracker.evaluate('bottom-and-dwell', 5, 6500), { satisfied: false, remainingMs: null })

  // User scrolls back to bottom at t=7000 (6s continuous dwell >= 5s): satisfied immediately!
  tracker.update({ viewing: true, atBottom: true, now: 7000 })
  assert.deepEqual(tracker.evaluate('bottom-and-dwell', 5, 7000), { satisfied: true, remainingMs: null })
})

test('continuous dwell resets to zero when focus, visibility, or panel coverage breaks', () => {
  const tracker = new ReadConditionTracker()
  tracker.update({ viewing: true, atBottom: true, now: 1000 })
  assert.deepEqual(tracker.evaluate('dwell', 5, 4000), { satisfied: false, remainingMs: 2000 })

  // Window blurs at t=4500.
  tracker.update({ viewing: false, atBottom: true, now: 4500 })
  assert.deepEqual(tracker.evaluate('dwell', 5, 4500), { satisfied: false, remainingMs: null })

  // Returns at t=5000: needs a fresh full 5s (until t=10000).
  tracker.update({ viewing: true, atBottom: true, now: 5000 })
  assert.deepEqual(tracker.evaluate('dwell', 5, 9000), { satisfied: false, remainingMs: 1000 })
  assert.deepEqual(tracker.evaluate('dwell', 5, 10_000), { satisfied: true, remainingMs: null })
})

test('bottom-or-dwell satisfies on either reaching bottom or completing continuous dwell', () => {
  const tracker = new ReadConditionTracker()
  tracker.update({ viewing: true, atBottom: false, now: 0 })
  assert.deepEqual(tracker.evaluate('bottom-or-dwell', 5, 2000), { satisfied: false, remainingMs: 3000 })
  assert.deepEqual(tracker.evaluate('bottom-or-dwell', 5, 5000), { satisfied: true, remainingMs: null })

  tracker.resetSession()
  tracker.update({ viewing: true, atBottom: true, now: 1000 })
  assert.deepEqual(tracker.evaluate('bottom-or-dwell', 5, 1000), { satisfied: true, remainingMs: null })
})

test('bottom, manual, immediate, resetDwell, and suppressUntilLeave behave as specified', () => {
  const tracker = new ReadConditionTracker()
  tracker.update({ viewing: true, atBottom: true, now: 0 })

  assert.deepEqual(tracker.evaluate('manual', 5, 99_000), { satisfied: false, remainingMs: null })
  assert.deepEqual(tracker.evaluate('immediate', 5, 99_000), { satisfied: false, remainingMs: null })
  assert.deepEqual(tracker.evaluate('bottom', 5, 0), { satisfied: true, remainingMs: null })

  // A new turn completing while viewing restarts the dwell clock.
  tracker.resetDwell(5000)
  assert.deepEqual(tracker.evaluate('dwell', 5, 8000), { satisfied: false, remainingMs: 2000 })
  assert.deepEqual(tracker.evaluate('dwell', 5, 10_000), { satisfied: true, remainingMs: null })

  // Manual "Mark as unread" while already viewing suppresses auto-read until leaving the session.
  tracker.suppressUntilLeave()
  tracker.update({ viewing: true, atBottom: true, now: 12_000 })
  assert.deepEqual(tracker.evaluate('bottom', 5, 12_000), { satisfied: false, remainingMs: null })
  assert.deepEqual(tracker.evaluate('dwell', 5, 99_000), { satisfied: false, remainingMs: null })

  tracker.resetSession()
  tracker.update({ viewing: true, atBottom: true, now: 20_000 })
  assert.deepEqual(tracker.evaluate('bottom', 5, 20_000), { satisfied: true, remainingMs: null })
})
