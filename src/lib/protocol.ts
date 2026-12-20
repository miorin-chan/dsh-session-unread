/**
 * Shared configuration contract, persisted record schema, and Host–Client guard
 * protocol for `@miorin/dsh-session-unread`.
 */

export const PACKAGE_NAME = '@miorin/dsh-session-unread'
export const ENTRY_ID = 'dsh-session-unread'
export const DOMAIN_NAME = 'dsh_session_unread'
export const GUARD_ENDPOINT = '/api/dsh-session-unread/guard'

export const READ_RULES = [
  'bottom-and-dwell',
  'bottom-or-dwell',
  'bottom',
  'dwell',
  'manual',
  'immediate',
] as const

export type ReadRule = (typeof READ_RULES)[number]

export const MIN_DWELL_SECONDS = 1
export const MAX_DWELL_SECONDS = 300
export const DEFAULT_DWELL_SECONDS = 5
export const DEFAULT_READ_RULE: ReadRule = 'bottom-and-dwell'
export const BOTTOM_THRESHOLD_PX = 24

export interface UnreadConfig {
  readonly persistUnread: boolean
  readonly readRule: ReadRule
  readonly dwellSeconds: number
  readonly clearOnReply: boolean
}

export const DEFAULT_CONFIG: UnreadConfig = {
  persistUnread: true,
  readRule: DEFAULT_READ_RULE,
  dwellSeconds: DEFAULT_DWELL_SECONDS,
  clearOnReply: true,
}

export function isReadRule(value: unknown): value is ReadRule {
  return typeof value === 'string' && (READ_RULES as readonly string[]).includes(value)
}

export function ruleUsesDwell(rule: ReadRule): boolean {
  return rule === 'bottom-and-dwell' || rule === 'bottom-or-dwell' || rule === 'dwell'
}

export function ruleUsesBottom(rule: ReadRule): boolean {
  return rule === 'bottom-and-dwell' || rule === 'bottom-or-dwell' || rule === 'bottom'
}

export function ruleDefersNativeAck(rule: ReadRule): boolean {
  return rule !== 'immediate'
}

export function clampDwellSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_DWELL_SECONDS
  const rounded = Math.round(value)
  return Math.max(MIN_DWELL_SECONDS, Math.min(MAX_DWELL_SECONDS, rounded))
}

/** Parse a user-entered dwell duration in whole seconds, returning undefined when invalid. */
export function parseDwellSeconds(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(parsed)) return undefined
  if (parsed < MIN_DWELL_SECONDS || parsed > MAX_DWELL_SECONDS) return undefined
  return parsed
}

export function normalizeConfig(raw: Partial<UnreadConfig> | undefined): UnreadConfig {
  return {
    persistUnread: typeof raw?.persistUnread === 'boolean' ? raw.persistUnread : DEFAULT_CONFIG.persistUnread,
    readRule: isReadRule(raw?.readRule) ? raw.readRule : DEFAULT_CONFIG.readRule,
    dwellSeconds: typeof raw?.dwellSeconds === 'number' && Number.isFinite(raw.dwellSeconds)
      ? clampDwellSeconds(raw.dwellSeconds)
      : DEFAULT_CONFIG.dwellSeconds,
    clearOnReply: typeof raw?.clearOnReply === 'boolean' ? raw.clearOnReply : DEFAULT_CONFIG.clearOnReply,
  }
}

export interface PersistedUnreadRecord {
  /** Latest completed turn observed when marked unread (0 for cold manual marks). */
  readonly completedTurn: number
  /** Whether the latest completed turn ended with an execution error. */
  readonly failed: boolean
  /** True when the reminder originated from an explicit user unread mark. */
  readonly manual: boolean
  /** Epoch milliseconds of the last update. */
  readonly updatedAt: number
}

export function isPersistedUnreadRecord(value: unknown): value is PersistedUnreadRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.completedTurn === 'number'
    && Number.isInteger(record.completedTurn)
    && record.completedTurn >= 0
    && typeof record.failed === 'boolean'
    && typeof record.manual === 'boolean'
    && typeof record.updatedAt === 'number'
    && Number.isFinite(record.updatedAt)
    && record.updatedAt >= 0
}

export function parsePersistedUnreadRecord(value: unknown): PersistedUnreadRecord {
  if (!isPersistedUnreadRecord(value)) {
    throw new TypeError('Invalid persisted unread session record')
  }
  return {
    completedTurn: value.completedTurn,
    failed: value.failed,
    manual: value.manual,
    updatedAt: value.updatedAt,
  }
}

export type GuardRequest =
  | {
    readonly action: 'enter'
    readonly sessionId: string
    readonly clientId: string
    readonly wasUnread: boolean
    readonly wasManualUnread: boolean
  }
  | { readonly action: 'disarm'; readonly sessionId: string; readonly clientId: string }
  | { readonly action: 'leave'; readonly sessionId: string; readonly clientId: string }
  | { readonly action: 'clear'; readonly sessionId: string; readonly clientId: string }

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim() && !value.includes('\0')
}

export function parseGuardRequest(value: unknown): GuardRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const body = value as Record<string, unknown>
  if (!isValidId(body.sessionId) || !isValidId(body.clientId)) return undefined
  switch (body.action) {
    case 'enter':
      return typeof body.wasUnread === 'boolean' && typeof body.wasManualUnread === 'boolean'
        ? {
          action: 'enter',
          sessionId: body.sessionId,
          clientId: body.clientId,
          wasUnread: body.wasUnread,
          wasManualUnread: body.wasManualUnread,
        }
        : undefined
    case 'disarm':
      return { action: 'disarm', sessionId: body.sessionId, clientId: body.clientId }
    case 'leave':
      return { action: 'leave', sessionId: body.sessionId, clientId: body.clientId }
    case 'clear':
      return { action: 'clear', sessionId: body.sessionId, clientId: body.clientId }
    default:
      return undefined
  }
}

export interface GuardStateResponse {
  readonly persistedCount: number
  readonly unreadIds: readonly string[]
}
