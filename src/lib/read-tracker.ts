/**
 * Pure client-side read-condition evaluator for scroll-to-bottom and continuous
 * focused dwell tracking.
 */

import { BOTTOM_THRESHOLD_PX } from './protocol.js'

export interface ViewingConditions {
  readonly requireDwell: boolean
  readonly dwellSeconds: number
  readonly requireBottom: boolean
}

export interface ScrollGeometry {
  readonly scrollTop: number
  readonly clientHeight: number
  readonly scrollHeight: number
  readonly spacerHeight: number
}

/**
 * Determine whether the conversation scrollport has reached the content floor,
 * subtracting any temporary fold-animation spacer height.
 */
export function isBottomReached(
  geometry: ScrollGeometry,
  thresholdPx: number = BOTTOM_THRESHOLD_PX,
): boolean {
  if (geometry.clientHeight <= 0) return false
  const contentHeight = Math.max(0, geometry.scrollHeight - Math.max(0, geometry.spacerHeight))
  const floor = Math.max(0, contentHeight - geometry.clientHeight)
  return floor - geometry.scrollTop <= thresholdPx
}

export interface ReadEvaluation {
  readonly satisfied: boolean
  /** Milliseconds until the dwell threshold is met, or null when no timer is needed. */
  readonly remainingMs: number | null
}

export interface TrackerInput {
  readonly viewing: boolean
  readonly atBottom: boolean
  readonly now: number
}

/**
 * Tracks continuous focused viewing for the active unread session.
 * Leaving the session, losing window focus, hiding the tab, or covering the
 * conversation with another panel resets the continuous dwell clock to zero.
 */
export class ReadConditionTracker {
  private dwellStartedAt: number | null = null
  private viewing = false
  private atBottom = false
  private suppressed = false

  /** Whether auto-read is suppressed for this visit (e.g. user manually marked current session unread). */
  get isSuppressed(): boolean {
    return this.suppressed
  }

  /** Current continuous dwell elapsed in milliseconds. */
  elapsedMs(now: number): number {
    if (!this.viewing || this.dwellStartedAt === null) return 0
    return Math.max(0, now - this.dwellStartedAt)
  }

  /** Reset all state when switching to a different session. */
  resetSession(): void {
    this.dwellStartedAt = null
    this.viewing = false
    this.atBottom = false
    this.suppressed = false
  }

  /**
   * Restart the continuous dwell clock (for example when a new turn completes
   * while the user is already viewing the session).
   */
  resetDwell(now: number): void {
    this.suppressed = false
    this.dwellStartedAt = this.viewing ? now : null
  }

  /** Preserve a manual unread mark made while already viewing this session until the user leaves. */
  suppressUntilLeave(): void {
    this.suppressed = true
    this.dwellStartedAt = null
  }

  /** Update viewing and bottom state, resetting the continuous clock whenever viewing breaks. */
  update(input: TrackerInput): void {
    this.atBottom = input.atBottom
    if (this.suppressed) {
      this.viewing = false
      this.dwellStartedAt = null
      return
    }
    if (!input.viewing) {
      this.viewing = false
      this.dwellStartedAt = null
      return
    }
    if (!this.viewing || this.dwellStartedAt === null) {
      this.dwellStartedAt = input.now
    }
    this.viewing = true
  }

  /**
   * Evaluate whether the enabled viewing conditions are satisfied now and when to re-check next.
   * When `requireBottom` is enabled, floor contact is checked only after all other enabled viewing
   * conditions are already met; early bottom contact is never latched.
   */
  evaluate(conditions: ViewingConditions, now: number): ReadEvaluation {
    if (this.suppressed || !this.viewing || (!conditions.requireDwell && !conditions.requireBottom)) {
      return { satisfied: false, remainingMs: null }
    }
    if (conditions.requireDwell) {
      const dwellMs = Math.max(1, conditions.dwellSeconds) * 1000
      const elapsed = this.elapsedMs(now)
      if (elapsed < dwellMs) {
        return { satisfied: false, remainingMs: dwellMs - elapsed }
      }
    }
    if (conditions.requireBottom && !this.atBottom) {
      return { satisfied: false, remainingMs: null }
    }
    return { satisfied: true, remainingMs: null }
  }
}
