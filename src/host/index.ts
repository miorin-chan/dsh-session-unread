import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { SessionReadAction, SessionReadFrame, SessionStatusService } from '@deepseek-ai/dsh-client-ui-session-status'
import type { SessionId, SessionStore } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-storage-domain'
// @deepseek-ai/schemastery 3.20.1, src/index.ts (object, boolean, union, const, number), MIT.
import Schema from '@deepseek-ai/schemastery'
import type { ZodType } from 'zod'
import { createUnreadLedger, type SessionStatusSink, type UnreadStore } from '../lib/ledger.js'
import {
  DEFAULT_DWELL_SECONDS,
  DEFAULT_READ_RULE,
  DOMAIN_NAME,
  GUARD_ENDPOINT,
  MAX_DWELL_SECONDS,
  MIN_DWELL_SECONDS,
  READ_RULES,
  clampDwellSeconds,
  isPersistedUnreadRecord,
  isReadRule,
  parseGuardRequest,
  parsePersistedUnreadRecord,
  type PersistedUnreadRecord,
  type UnreadConfig,
} from '../lib/protocol.js'

export const inject = ['storageDomain', 'sessions'] as const

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' }

export const Config = Schema.object({
  persistUnread: Schema.boolean().default(true).volatile(),
  readRule: Schema.union(READ_RULES.map(rule => Schema.const(rule))).default(DEFAULT_READ_RULE).volatile(),
  dwellSeconds: Schema.number()
    .min(MIN_DWELL_SECONDS)
    .max(MAX_DWELL_SECONDS)
    .step(1)
    .default(DEFAULT_DWELL_SECONDS)
    .volatile(),
  clearOnReply: Schema.boolean().default(true).volatile(),
})

const persistedRecordSchema = {
  parse(value: unknown): PersistedUnreadRecord {
    return parsePersistedUnreadRecord(value)
  },
  safeParse(value: unknown) {
    if (!isPersistedUnreadRecord(value)) {
      return { success: false as const, error: new TypeError('Invalid persisted unread session record') }
    }
    return { success: true as const, data: parsePersistedUnreadRecord(value) }
  },
} as unknown as ZodType<PersistedUnreadRecord>

function sourceKind(source: unknown): string | undefined {
  if (typeof source !== 'object' || source === null || !('kind' in source)) return undefined
  return typeof source.kind === 'string' ? source.kind : undefined
}

export async function apply(ctx: Context, config: ReturnType<typeof Config> = Config({})): Promise<void> {
  const domain = await ctx.storageDomain.open({
    name: DOMAIN_NAME,
    version: 1,
    tables: {
      unread: { valueSchema: persistedRecordSchema },
    },
  })

  const table = domain.table('unread')
  const store: UnreadStore = {
    entries: () => table.entries(),
    get: sessionId => table.get(sessionId),
    put: (sessionId, record) => table.put(sessionId, record),
    delete: async sessionId => { await table.delete(sessionId) },
  }

  let activeStatus: SessionStatusService | undefined
  const statusSink: SessionStatusSink = {
    mark: (sessionId, action) => {
      if (activeStatus === undefined) {
        return Promise.reject(Object.assign(new Error('Session status service unavailable'), {
          code: 'session-status/unavailable',
        }))
      }
      return activeStatus.mark(sessionId as SessionId, action as SessionReadAction)
    },
  }

  const readConfig = (): UnreadConfig => {
    const rawRule = config.readRule.get()
    return {
      persistUnread: config.persistUnread.get(),
      readRule: isReadRule(rawRule) ? rawRule : DEFAULT_READ_RULE,
      dwellSeconds: clampDwellSeconds(config.dwellSeconds.get()),
      clearOnReply: config.clearOnReply.get(),
    }
  }

  // The same Cordis key has distinct Host and Client declarations in this bundle.
  const hostSessions = ctx.sessions as unknown as Pick<SessionStore, 'get'>
  const ledger = createUnreadLedger({
    store,
    status: () => (activeStatus === undefined ? undefined : statusSink),
    getConfig: readConfig,
    isSubagent: sessionId => hostSessions.get(sessionId as SessionId)?.header.origin === 'subagent',
    onError: (message, error) => {
      console.warn(`[dsh-session-unread] ${message}:`, error)
    },
  })

  const lifetime = new AbortController()

  ctx.effect(() => async () => {
    lifetime.abort()
    await ledger.flush()
    await domain.close()
  }, 'session-unread: close storage domain')

  ctx.inject(['settings'], (scope) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber), 'session-unread: custom settings panel')
  })

  ctx.on('loader/volatile-update' as never, () => {
    void ledger.onConfigUpdated()
  })

  ctx.on('session/event', (session, event) => {
    const subagent = session.header.origin === 'subagent'
    if (event.type === 'turn/end') {
      void ledger.onTurnEnd(session.id, event.data.turn, event.data.reason.kind === 'error', subagent)
      return
    }
    if (event.type === 'user/message' && sourceKind(event.data.source) === 'user') {
      void ledger.onUserReply(session.id, subagent)
    }
  }, { global: true })

  ctx.inject(['sessionStatus'], (scope) => {
    scope.effect(() => {
      const status = scope.sessionStatus
      activeStatus = status
      const streamAbort = new AbortController()
      const signal = AbortSignal.any([lifetime.signal, streamAbort.signal])

      const loop = (async () => {
        try {
          for await (const frame of status.follow(signal) as AsyncIterable<SessionReadFrame>) {
            if (signal.aborted) break
            if (frame.type === 'baseline') {
              await ledger.onBaseline(frame.items)
            } else {
              await ledger.onStatusChanged(frame.state)
            }
          }
        } catch (error) {
          if (!signal.aborted) {
            console.warn('[dsh-session-unread] Reading status stream stopped:', error)
          }
        }
      })()

      return async () => {
        if (activeStatus === status) activeStatus = undefined
        streamAbort.abort()
        await loop
      }
    }, 'session-unread: follow Host reading state')
  })

  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: GUARD_ENDPOINT,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      async fetch(request) {
        if (lifetime.signal.aborted || request.signal.aborted) {
          return new Response(null, { status: 503, headers: NO_STORE_HEADERS })
        }
        if (request.method === 'GET') {
          return Response.json(ledger.snapshot(), { headers: NO_STORE_HEADERS })
        }
        const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
        if (contentType !== 'application/json') {
          return Response.json({ error: 'unsupported-media-type' }, { status: 415, headers: NO_STORE_HEADERS })
        }
        const body: unknown = await request.json().catch(() => null)
        const parsed = parseGuardRequest(body)
        if (parsed === undefined) {
          return Response.json({ error: 'invalid-guard-request' }, { status: 400, headers: NO_STORE_HEADERS })
        }
        await ledger.onGuardRequest(parsed)
        return Response.json({ ok: true }, { headers: NO_STORE_HEADERS })
      },
    }), 'session-unread: authenticated guard route')
  })
}
