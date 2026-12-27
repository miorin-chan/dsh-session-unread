import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertEightLocaleParity,
  createObservableSource,
  createTestConfigForm,
  createTestContext,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'

const ENTRY_ID = 'dsh-session-unread'

const stubComponent = () => null
const loaded = loadClientBundle(new URL('../client.js', import.meta.url), {
  expectedId: '@miorin/dsh-session-unread',
  react: {
    forwardRef: (fn: unknown) => fn,
    useCallback: (fn: unknown) => fn,
    useEffect: () => {},
    useId: () => 'test-id',
    useMemo: (fn: () => unknown) => fn(),
    useRef: (init: unknown) => ({ current: init }),
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
  },
  jsxRuntime: {
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
    Fragment: Symbol.for('react.fragment'),
  },
  primitives: new Proxy({}, { get: () => stubComponent }),
})
const { plugin } = loaded

function fakeContext() {
  const form = createTestConfigForm({
    persistUnread: true,
    requireDwell: true,
    dwellSeconds: 1,
    requireBottom: true,
    clearOnReply: true,
  })
  const sessionsList = createObservableSource<{ phase: string; ids: string[]; byId: Record<string, unknown> }>({
    phase: 'ready',
    ids: [],
    byId: {},
  })
  const sessionStatus = Object.assign(
    createObservableSource(new Map<string, { completionUnread: boolean; completionFailed: boolean }>()),
    {
      readingReady: createObservableSource(true),
      mark: async () => {},
    },
  )
  const panelInfo = createObservableSource<{ activePanelId: string | null }>({ activePanelId: null })
  const sessions = {
    list: sessionsList,
    binding: (_id: string): unknown => undefined,
  }

  const ctx = createTestContext({
    services: {
      sessions,
      uiSession: { sessionStatus },
      layout: { panelInfo },
    },
  })
  ctx.configForms.register(ENTRY_ID, form)

  return { ctx, form, sessions, sessionsList, sessionStatus, panelInfo }
}

test('declares all required Client Cordis services in inject', () => {
  assert.deepEqual(plugin.inject, [
    'locale',
    'slots',
    'sessions',
    'uiSession',
    'uiSession:sessionStatus',
    'layout',
    'configForms',
  ])
})

test('registers 8-locale labels and settings slot and cleans up on dispose', () => {
  const { ctx, form, sessionsList, sessionStatus, panelInfo } = fakeContext()
  plugin.apply(ctx)

  const registeredLocale = ctx.locale.getNamespace(ENTRY_ID)
  assert.ok(registeredLocale, 'locale namespace is registered')
  assertEightLocaleParity(registeredLocale)

  const slot = ctx.slots.get('plugins.bundle.config')
  assert.ok(slot, 'registers settings panel on plugins.bundle.config')
  assert.equal(slot.options.key, '@miorin/dsh-session-unread')
  assert.equal(slot.component({ view: 'summary', form, t: (k: string) => k }), null)
  const page = slot.component({ view: 'page', form, t: (k: string) => k })
  assert.ok(page, 'renders settings panel in page view')
  const rendered = page.type(page.props)
  assert.equal(rendered.props['data-dsh-session-unread-settings'], '')
  assert.equal(rendered.props.children.length, 2, 'groups persistence and read conditions into two sections')
  assert.equal(rendered.props.children[1].props['data-dsh-session-unread-conditions'], '')

  ctx.disposeSync()
  ctx.assertClean([sessionsList, sessionStatus, sessionStatus.readingReady, panelInfo])
})

test('switching sessions and hiding the page notify the guard, disabling the plugin sends no late request', t => {
  const { ctx, sessionsList, sessionStatus, panelInfo } = fakeContext()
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
  ctx.disposeSync()
  events.dispatchEvent(new Event('pagehide'))
  select('c')
  assert.equal(sessionsList.listenerCount, 0)
  ctx.assertClean([sessionsList, sessionStatus, sessionStatus.readingReady, panelInfo])
  assert.equal(calls.length, 4)
})

test('a late entry-guard re-mark does not suppress auto-read for the rest of the visit', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 })

  class FakeElement {
    attrs = new Map<string, string>()
    style = { height: '' }
    scrollTop = 400
    clientHeight = 600
    scrollHeight = 1000
    listeners = new Map<string, Set<() => void>>()
    queries = new Map<string, FakeElement | null>()

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null
    }
    addEventListener(type: string, listener: () => void): void {
      let set = this.listeners.get(type)
      if (set === undefined) {
        set = new Set()
        this.listeners.set(type, set)
      }
      set.add(listener)
    }
    removeEventListener(type: string, listener: () => void): void {
      this.listeners.get(type)?.delete(listener)
    }
    querySelector(selector: string): FakeElement | null {
      return this.queries.get(selector) ?? null
    }
  }

  const scroller = new FakeElement()
  const flow = new FakeElement()
  scroller.queries.set('[data-chat-flow]', flow)
  const container = new FakeElement()
  container.attrs.set('data-conversation-content', '')
  container.attrs.set('data-conversation-variant', 'main')
  container.attrs.set('data-content-phase', 'active')
  container.queries.set('[data-conversation-scroll]', scroller)

  const documentEvents = new EventTarget()
  const fakeDocument = Object.assign(documentEvents, {
    visibilityState: 'visible',
    hasFocus: () => true,
    querySelectorAll: () => [container],
    getElementById: () => null,
    body: null,
  })
  const frames = new Map<number, () => void>()
  let frameId = 0
  const requestFrame = (callback: () => void): number => {
    const id = ++frameId
    frames.set(id, callback)
    return id
  }
  const cancelFrame = (id: number): void => { frames.delete(id) }
  const runFrame = (): void => {
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback()
  }
  const fakeWindow = Object.assign(new EventTarget(), {
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
  })

  const originalWindow = globalThis.window
  const originalDocument = (globalThis as any).document
  const originalMutationObserver = (globalThis as any).MutationObserver
  const originalResizeObserver = (globalThis as any).ResizeObserver
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame
  const originalCancelAnimationFrame = globalThis.cancelAnimationFrame
  Object.assign(globalThis, {
    window: fakeWindow,
    document: fakeDocument,
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
  })
  Reflect.deleteProperty(globalThis, 'MutationObserver')
  Reflect.deleteProperty(globalThis, 'ResizeObserver')

  const calls: Array<{ action: string; sessionId: string }> = []
  t.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body)) as { action: string; sessionId: string }
    calls.push(body)
    return Response.json({ ok: true })
  })

  const { ctx, sessions, sessionsList, sessionStatus, panelInfo } = fakeContext()
  const binding = {
    sessionId: 's1',
    session: createObservableSource({ openState: 'open' }),
    eventSource: createObservableSource({ entries: [] }),
  }
  sessions.binding = (id: string) => id === 's1' ? binding : undefined
  const setUnread = (unread: boolean) => {
    sessionStatus.set(new Map([['s1', { completionUnread: unread, completionFailed: false }]]))
  }
  setUnread(true)
  sessionStatus.readingReady.set(true)

  plugin.apply(ctx)
  container.attrs.set('data-conversation-session', 's1')
  sessionsList.set({ phase: 'ready', ids: [], byId: { s1: { id: 's1', retainedBy: { mainView: 1 } } } })
  runFrame()
  runFrame()
  runFrame()
  runFrame()

  t.after(() => {
    ctx.disposeSync()
    ctx.assertClean([sessionsList, sessionStatus, sessionStatus.readingReady, panelInfo, binding.session, binding.eventSource])
    Object.assign(globalThis, {
      window: originalWindow,
      document: originalDocument,
      MutationObserver: originalMutationObserver,
      ResizeObserver: originalResizeObserver,
      requestAnimationFrame: originalRequestAnimationFrame,
      cancelAnimationFrame: originalCancelAnimationFrame,
    })
    if (originalDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
    if (originalMutationObserver === undefined) Reflect.deleteProperty(globalThis, 'MutationObserver')
    if (originalResizeObserver === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  // The client disarms its entry-clear guard, then a late native acknowledge reaches the Host
  // and the Host restores the reminder, producing a read -> unread transition during the visit.
  t.mock.timers.tick(700)
  setUnread(false)
  setUnread(true)
  runFrame()
  runFrame()

  t.mock.timers.tick(4000)
  assert.ok(calls.some(call => call.action === 'clear' && call.sessionId === 's1'),
    'conditions met after the entry-guard re-mark must still clear the unread state')
})
