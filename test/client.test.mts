import assert from 'node:assert/strict'
import { test } from 'node:test'

/** Capture the module registration the browser module loader would receive. */
let registration: { id: string; factory: (req: (id: string) => unknown) => any } | undefined
;(globalThis as any).window = {
  __ModuleLoader__: {
    load(entry: any) {
      registration = entry
    },
  },
}
await import('../client.js')

assert.ok(registration, 'client.js registered a module loader entry')
assert.equal(registration.id, '@miorin/dsh-session-unread')

const stubComponent = () => null
const fakeModules: Record<string, unknown> = {
  react: {
    useCallback: (fn: unknown) => fn,
    useEffect: () => {},
    useId: () => 'test-id',
    useMemo: (fn: () => unknown) => fn(),
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
  },
  'react/jsx-runtime': {
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
    Fragment: Symbol.for('react.fragment'),
  },
  '@deepseek-ai/dsh-client-ui-primitives': new Proxy({}, { get: () => stubComponent }),
}

const plugin = registration.factory((id: string) => {
  if (id in fakeModules) return fakeModules[id]
  throw new Error(`Unexpected runtime require: ${id}`)
})

function observable<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next: T) {
      value = next
      for (const listener of listeners) listener()
    },
    get count() { return listeners.size },
  }
}

function fakeContext() {
  const effects: Array<{ label?: string; dispose: () => void }> = []
  const locales = new Map<string, Record<string, unknown>>()
  const slots = new Map<string, { meta: any; Component: any }>()
  const formStore = observable({
    status: 'ready',
    writable: true,
    value: { persistUnread: true, requireDwell: true, dwellSeconds: 3, requireBottom: true, clearOnReply: true },
  })
  const sessionsList = observable({ phase: 'ready', ids: [], byId: {} })
  const sessionStatus = Object.assign(observable(new Map()), {
    readingReady: observable(true),
    mark: async () => {},
  })
  const panelInfo = observable({ activePanelId: null })

  const ctx = {
    effect(install: () => () => void, label?: string) {
      const dispose = install()
      effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(namespace: string, labels: Record<string, unknown>) {
        locales.set(namespace, labels)
        return () => { locales.delete(namespace) }
      },
    },
    slots: {
      inject(_owner: string, install: () => () => void) {
        return install()
      },
      register(meta: any, Component: any) {
        slots.set(meta.name, { meta, Component })
        return () => { slots.delete(meta.name) }
      },
    },
    sessions: {
      list: sessionsList,
      binding: () => undefined,
    },
    uiSession: {
      sessionStatus,
    },
    layout: {
      panelInfo,
    },
    configForms: {
      get: () => ({
        ...formStore,
        set: async () => true,
      }),
    },
  }
  return { ctx, effects, locales, slots, formStore, sessionsList, sessionStatus, panelInfo }
}

test('declares all required Client Cordis services in inject', () => {
  assert.deepEqual(plugin.inject, [
    'locale',
    'slots',
    'sessions',
    'uiSession',
    'uiSession.sessionStatus',
    'layout',
    'configForms',
  ])
})

test('registers 8-locale labels and settings slot and cleans up on dispose', () => {
  const { ctx, effects, locales, slots } = fakeContext()
  plugin.apply(ctx)

  assert.equal(effects.length, 3, 'registers locale, observer, and settings slot effects')
  const registeredLocale = locales.get('dsh-session-unread')
  assert.ok(registeredLocale, 'locale namespace is registered')
  assert.equal(Object.keys(registeredLocale).length, 8, 'all 8 DSH locales are present')

  const slot = slots.get('plugins.bundle.config')
  assert.ok(slot, 'registers settings panel on plugins.bundle.config')
  assert.equal(slot.meta.key, '@miorin/dsh-session-unread')
  assert.equal(slot.Component({ view: 'summary', form: ctx.configForms.get(), t: (k: string) => k }), null)
  const page = slot.Component({ view: 'page', form: ctx.configForms.get(), t: (k: string) => k })
  assert.ok(page, 'renders settings panel in page view')
  const rendered = page.type(page.props)
  assert.equal(rendered.props['data-dsh-session-unread-settings'], '')
  assert.equal(rendered.props.children.length, 2, 'groups persistence and read conditions into two sections')
  assert.equal(rendered.props.children[1].props['data-dsh-session-unread-conditions'], '')

  for (const effect of effects) effect.dispose()
  assert.equal(locales.size, 0, 'disposing removes locale namespace')
  assert.equal(slots.size, 0, 'disposing removes settings panel slot')
})

test('switching sessions and hiding the page notify the guard, disabling the plugin sends no late request', t => {
  const { ctx, effects, sessionsList } = fakeContext()
  const events = new EventTarget()
  const originalWindow = globalThis.window
  Object.assign(globalThis, { document: new EventTarget(), window: events })
  t.after(() => {
    Object.assign(globalThis, { window: originalWindow })
    Reflect.deleteProperty(globalThis, 'document')
  })
  const calls: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    const { action, sessionId } = JSON.parse(String(options.body))
    calls.push([path, action, sessionId, options.keepalive])
    return Response.json({ ok: true })
  })
  const select = (id: string) => sessionsList.set({ phase: 'ready', ids: [], byId: { [id]: { id, retainedBy: { mainView: 1 } } } })
  const guard = '/api/dsh-session-unread/guard'
  select('a')
  plugin.apply(ctx)
  select('b')
  events.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(calls, [[guard, 'enter', 'a', false], [guard, 'leave', 'a', false],
    [guard, 'enter', 'b', false], [guard, 'leave', 'b', true]])
  for (const effect of effects) effect.dispose()
  events.dispatchEvent(new Event('pagehide'))
  select('c')
  assert.equal(sessionsList.count, 0)
  assert.equal(calls.length, 4)
})
