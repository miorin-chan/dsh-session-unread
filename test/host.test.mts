import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Config, apply, inject } from '../index.js'
import { GUARD_ENDPOINT } from '../lib/protocol.js'

test('host plugin declares storageDomain and sessions in inject and validates volatile Config', () => {
  assert.deepEqual(inject, ['storageDomain', 'sessions'])
  const cfg = Config({})
  assert.equal(cfg.persistUnread.get(), true)
  assert.equal(cfg.requireDwell.get(), true)
  assert.equal(cfg.dwellSeconds.get(), 1)
  assert.equal(cfg.requireBottom.get(), true)
  assert.equal(cfg.clearOnReply.get(), true)
})

test('host plugin restores persisted unread, handles guard routes, and cleans up on dispose', async () => {
  const stored = new Map<string, any>([
    ['sess-persisted', { completedTurn: 2, failed: false, manual: false, updatedAt: 100 }],
  ])
  const marks: Array<{ id: string; action: any }> = []
  const disposers: Array<() => void | Promise<void>> = []
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  let routeHandler: ((req: Request) => Promise<Response>) | undefined
  let settingsAuto: boolean | undefined
  let domainClosed = false
  let streamAborted = false
  let failure: 'unavailable' | 'not-found' | undefined

  const ctx: any = {
    fiber: { id: 'dsh-session-unread' },
    storageDomain: {
      async open() {
        return {
          table() {
            return {
              entries: () => [...stored.entries()],
              get: (k: string) => stored.get(k),
              put: async (k: string, v: any) => { stored.set(k, v) },
              delete: async (k: string) => stored.delete(k),
            }
          },
          async close() { domainClosed = true },
        }
      },
    },
    sessions: {
      get: () => undefined,
    },
    settings: {
      configure(opts: { auto: boolean }) {
        settingsAuto = opts.auto
        return () => { settingsAuto = undefined }
      },
    },
    sessionStatus: {
      async mark(id: string, action: any) {
        if (failure) throw Object.assign(new Error(failure), { code: `session-status/${failure}` })
        marks.push({ id, action })
      },
      async *follow(signal: AbortSignal) {
        yield { type: 'baseline', items: [] }
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            streamAborted = true
            resolve()
          }, { once: true })
        })
      },
    },
    connection: {
      fetch: {
        register(route: { path: string; fetch: (req: Request) => Promise<Response> }) {
          assert.equal(route.path, GUARD_ENDPOINT)
          routeHandler = route.fetch
          return () => { routeHandler = undefined }
        },
      },
    },
    effect(install: () => () => void | Promise<void>) {
      const dispose = install()
      disposers.push(dispose)
      return dispose
    },
    inject(_deps: string[], callback: (scope: any) => void) {
      callback(ctx)
    },
    on(event: string, fn: (...args: any[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {}
    },
  }

  await apply(ctx, Config({}))
  // Give the background follow() baseline microtask a tick to finish restoring.
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(settingsAuto, false, 'disables auto-generated settings form')
  assert.deepEqual(marks, [{ id: 'sess-persisted', action: { type: 'unread' } }])
  assert.ok(routeHandler, 'registers guard fetch route')

  // GET returns persisted unread snapshot.
  const getRes = await routeHandler!(new Request(`http://localhost${GUARD_ENDPOINT}`, { method: 'GET' }))
  assert.equal(getRes.status, 200)
  assert.deepEqual(await getRes.json(), { persistedCount: 1, unreadIds: ['sess-persisted'] })

  // Invalid content type -> 415.
  const wrongType = await routeHandler!(new Request(`http://localhost${GUARD_ENDPOINT}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  }))
  assert.equal(wrongType.status, 415)

  // Invalid payload -> 400.
  const badBody = await routeHandler!(new Request(`http://localhost${GUARD_ENDPOINT}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'bogus', sessionId: 'x', clientId: 'c' }),
  }))
  assert.equal(badBody.status, 400)

  const clear = (throughTurn = 2) => routeHandler!(new Request(`http://localhost${GUARD_ENDPOINT}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'clear', sessionId: 'sess-persisted', clientId: 'tab-1', throughTurn }),
  }))
  failure = 'unavailable'
  assert.equal((await clear(1)).status, 200, 'a stale receipt does not need retry even if the service is down')
  assert.equal((await clear()).status, 503)
  assert.ok(stored.has('sess-persisted'), 'failed native mark must keep the reminder for retry')
  failure = undefined
  const clearRes = await clear()
  assert.equal(clearRes.status, 200)
  assert.equal(stored.has('sess-persisted'), false)
  assert.deepEqual(marks.at(-1), { id: 'sess-persisted', action: { type: 'read', throughTurn: 2 } })

  stored.set('sess-persisted', { completedTurn: 3, failed: false, manual: false, updatedAt: 200 })
  failure = 'not-found'
  assert.equal((await clear(3)).status, 200, 'a deleted session does not need retry')
  assert.ok(!stored.has('sess-persisted'))

  // Unload cleans up every resource cleanly.
  for (const dispose of disposers.reverse()) await dispose()
  assert.equal(routeHandler, undefined)
  assert.equal(streamAborted, true)
  assert.equal(domainClosed, true)
})
