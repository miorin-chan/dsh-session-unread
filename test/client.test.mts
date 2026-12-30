import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  assertEightLocaleParity,
  createObservableSource,
  createTestConfigForm,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'

const ENTRY_ID = 'dsh-session-unread'

const bundle = loadClientBundle(new URL('../client.js', import.meta.url), {
  expectedId: '@miorin/dsh-session-unread',
})
const { plugin } = bundle

function setInputValue(
  dom: ReturnType<typeof installDomEnvironment>,
  input: HTMLInputElement,
  next: string,
): void {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, next)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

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

test('registers 8-locale labels and renders interactive settings panel in real DOM', async t => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const roots = bundle.createRootManager()
  const { ctx, form, sessionsList, sessionStatus, panelInfo } = fakeContext()
  t.after(async () => {
    await roots.unmountAllAsync()
    await ctx.dispose()
    ctx.assertClean([sessionsList, sessionStatus, sessionStatus.readingReady, panelInfo, form])
    dom.restore()
  })

  plugin.apply(ctx)

  const registeredLocale = ctx.locale.getNamespace(ENTRY_ID)
  assert.ok(registeredLocale, 'locale namespace is registered')
  assertEightLocaleParity(registeredLocale)
  const translate = ctx.locale.bind(ENTRY_ID)

  const slot = ctx.slots.get('plugins.bundle.config')
  assert.ok(slot, 'registers settings panel on plugins.bundle.config')
  assert.equal(slot.options.key, '@miorin/dsh-session-unread')

  // Summary view renders empty
  const summaryView = await roots.mountSlotAsync(slot, {
    locale: ctx.locale,
    ownerProps: { view: 'summary', form },
  })
  assert.ok(!summaryView.container.firstElementChild)
  assert.equal(summaryView.container.textContent, '')
  await summaryView.unmountAsync()

  // Page view renders two sections, 4 switches, and dwellSeconds numeric input
  const pageView = await roots.mountSlotAsync(slot, {
    locale: ctx.locale,
    ownerProps: { view: 'page', form },
  })
  const container = pageView.container
  const settingsRoot = container.querySelector('[data-dsh-session-unread-settings]')
  assert.ok(settingsRoot)
  assert.equal(settingsRoot.children.length, 2, 'groups persistence and read conditions into two sections')
  assert.ok(settingsRoot.children[1].hasAttribute('data-dsh-session-unread-conditions'))

  const switches = () => [...container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')]
  const dwellInput = () => container.querySelector<HTMLInputElement>('.dshsu-dwell-input input')
  const resetButton = () => container.querySelector<HTMLButtonElement>(
    `button[aria-label="${translate('dwellReset', { seconds: 1 })} · ${translate('dwellTitle')}"]`,
  )
  const alertOf = (el: Element | null) => el?.closest('.knobs-item')?.querySelector('[role="alert"]') ?? null

  assert.equal(switches().length, 4)
  assert.ok(dwellInput())
  assert.equal(dwellInput()!.value, '1')
  assert.equal(resetButton()!.disabled, true)

  // Clicking switches calls form.set(...)
  const [persistSwitch, requireDwellSwitch, requireBottomSwitch, replySwitch] = switches()
  await roots.act(async () => { persistSwitch.click() })
  await roots.act(async () => { requireBottomSwitch.click() })
  await roots.act(async () => { replySwitch.click() })
  await roots.act(async () => { requireDwellSwitch.click() })
  assert.deepEqual(form.setCalls, [
    ['persistUnread', false],
    ['requireBottom', false],
    ['clearOnReply', false],
    ['requireDwell', false],
  ])
  assert.ok(!dwellInput(), 'hides dwell duration input when requireDwell is off')
  assert.equal(
    container.querySelector('[data-dsh-session-unread-conditions] [role="status"]')?.textContent,
    translate('noConditionsManualHint'),
  )

  await roots.act(async () => { requireDwellSwitch.click() })
  assert.ok(dwellInput())
  assert.deepEqual(form.setCalls.at(-1), ['requireDwell', true])

  // Invalid dwellSeconds draft stays visible on blur with aria-invalid + alert and skips form.set
  form.clearWrites()
  const input = dwellInput()!
  await roots.act(async () => {
    input.focus()
    setInputValue(dom, input, '999')
  })
  await roots.act(async () => { input.blur() })
  assert.equal(input.value, '999')
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(alertOf(input)?.textContent, translate('dwellInvalid'))
  assert.equal(form.setCalls.length, 0)

  // Pressing Escape reverts invalid draft and clears aria-invalid + alert
  await roots.act(async () => {
    input.focus()
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  assert.equal(input.value, '1')
  assert.ok(!input.getAttribute('aria-invalid'))
  assert.ok(!alertOf(input))
  assert.equal(form.setCalls.length, 0)

  // Non-numeric draft is also rejected without committing
  await roots.act(async () => {
    input.focus()
    setInputValue(dom, input, 'abc')
  })
  await roots.act(async () => { input.blur() })
  assert.equal(input.value, 'abc')
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(form.setCalls.length, 0)
  await roots.act(async () => {
    input.focus()
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  assert.equal(input.value, '1')

  // Valid dwellSeconds commits on Enter and enables Reset
  await roots.act(async () => {
    input.focus()
    setInputValue(dom, input, '5')
  })
  await roots.act(async () => {
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  assert.deepEqual(form.setCalls, [['dwellSeconds', 5]])
  assert.equal(input.value, '5')
  assert.equal(resetButton()!.disabled, false)

  // Reset button (pointerdown + click) prevents blur-commit and resets dwellSeconds to default (1)
  form.clearWrites()
  await roots.act(async () => {
    input.focus()
    setInputValue(dom, input, '999')
  })
  const btn = resetButton()!
  const pointerDown = new dom.window.Event('pointerdown', { bubbles: true, cancelable: true })
  await roots.act(async () => {
    btn.dispatchEvent(pointerDown)
    btn.click()
  })
  assert.equal(pointerDown.defaultPrevented, true)
  assert.deepEqual(form.setCalls, [['dwellSeconds', 1]])
  assert.equal(input.value, '1')
  assert.ok(!input.getAttribute('aria-invalid'))
  assert.equal(resetButton()!.disabled, true)

  // Failed write displays save-error alert
  form.setRejectWrites(true)
  form.clearWrites()
  await roots.act(async () => { persistSwitch.click() })
  assert.deepEqual(form.setCalls, [['persistUnread', true]])
  assert.equal(alertOf(persistSwitch)?.textContent, translate('saveFailed'))

  // Read-only form disables controls and displays read-only feedback
  form.setRejectWrites(false)
  await roots.act(async () => { form.setWritable(false) })
  for (const control of [...switches(), dwellInput()!, resetButton()!]) {
    assert.equal(control.disabled, true)
  }
  assert.equal(
    replySwitch.closest('.knobs-item')?.querySelector('[role="status"]')?.textContent,
    translate('readOnly'),
  )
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

function observeSession(t: TestContext, clear = (_options: RequestInit) => Promise.resolve(Response.json({ ok: true }))) {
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

  const calls: Array<{ action: string; sessionId: string; throughTurn?: number }> = []
  t.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body)) as typeof calls[number]
    calls.push(body)
    if (body.action === 'clear') return clear(options)
    return Response.json({ ok: true })
  })

  const { ctx, form, sessions, sessionsList, sessionStatus, panelInfo } = fakeContext()
  const ended = (turn: number) => ({ event: { type: 'turn/end', data: { turn } } })
  const binding = {
    sessionId: 's1',
    session: createObservableSource({ openState: 'open' }),
    eventSource: createObservableSource({ entries: [] as ReturnType<typeof ended>[] }),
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

  const receipts = () => calls.filter(call => call.action === 'clear').map(call => {
    assert.equal(call.sessionId, 's1')
    return call.throughTurn
  })
  return { ctx, form, sessions, sessionsList, sessionStatus, panelInfo, binding, ended, setUnread, runFrame, scroller, receipts }
}

test('auto-read after a late entry re-mark waits for each observed completion and reports its turn', t => {
  const { sessions, sessionsList, binding, ended, setUnread, runFrame, receipts } = observeSession(t)
  // The client disarms its entry-clear guard, then a late native acknowledge reaches the Host
  // and the Host restores the reminder, producing a read -> unread transition during the visit.
  t.mock.timers.tick(700)
  setUnread(false)
  setUnread(true)
  runFrame()
  runFrame()

  t.mock.timers.tick(4000)
  assert.deepEqual(receipts(), [0])
  binding.eventSource.set({ entries: [ended(1)] })
  runFrame()
  runFrame()
  t.mock.timers.tick(800)
  binding.eventSource.set({ entries: [ended(1), ended(2)] })
  t.mock.timers.tick(400)
  assert.deepEqual(receipts(), [0])
  t.mock.timers.tick(700)
  assert.deepEqual(receipts(), [0, 2])

  // A reconnected binding may already contain the next completion before we subscribe.
  const replacement = { ...binding, eventSource: createObservableSource({ entries: [ended(3)] }) }
  sessions.binding = (id: string) => id === 's1' ? replacement : undefined
  sessionsList.set({ ...sessionsList.getSnapshot() })
  runFrame()
  runFrame()
  t.mock.timers.tick(1100)
  assert.deepEqual(receipts(), [0, 2, 3])
})

test('network and HTTP failures back off without overlapping or replaying a successful clear', async t => {
  const pending = Promise.withResolvers<Response>()
  let attempts = 0
  const { binding, ended, receipts, panelInfo } = observeSession(t, async () => {
    if (++attempts === 1) throw new TypeError('offline')
    if (attempts === 2) return new Response(null, { status: 503 })
    return pending.promise
  })
  binding.eventSource.set({ entries: [ended(4)] })
  t.mock.timers.tick(1100)
  await setImmediate()
  panelInfo.set({ activePanelId: null })
  t.mock.timers.tick(999)
  assert.deepEqual(receipts(), [4])
  t.mock.timers.tick(1)
  await setImmediate()
  assert.deepEqual(receipts(), [4, 4])
  t.mock.timers.tick(1999)
  assert.deepEqual(receipts(), [4, 4])
  t.mock.timers.tick(1)
  panelInfo.set({ activePanelId: null })
  t.mock.timers.tick(60_000)
  assert.deepEqual(receipts(), [4, 4, 4])
  pending.resolve(Response.json({ ok: true }))
  await setImmediate()
  panelInfo.set({ activePanelId: null })
  t.mock.timers.tick(60_000)
  assert.deepEqual(receipts(), [4, 4, 4])
})

test('a retry rechecks scroll position, continuous dwell and reading readiness', async t => {
  const { scroller, receipts, sessionStatus } = observeSession(t, async () => new Response(null, { status: 429 }))
  t.mock.timers.tick(1100)
  await setImmediate()
  scroller.scrollTop = 0
  t.mock.timers.tick(1000)
  assert.deepEqual(receipts(), [0])
  let focused = false
  t.mock.method(document, 'hasFocus', () => focused)
  window.dispatchEvent(new Event('blur'))
  scroller.scrollTop = 400
  for (const onScroll of scroller.listeners.get('scroll') ?? []) onScroll()
  t.mock.timers.tick(1200)
  focused = true
  window.dispatchEvent(new Event('focus'))
  t.mock.timers.tick(900)
  assert.deepEqual(receipts(), [0])
  sessionStatus.readingReady.set(false)
  t.mock.timers.tick(1200)
  assert.deepEqual(receipts(), [0])
  sessionStatus.readingReady.set(true)
  t.mock.timers.tick(1100)
  assert.deepEqual(receipts(), [0, 0])
})

test('bottom-only retry cannot use the previous layout to clear a new turn', async t => {
  const { form, binding, ended, receipts, runFrame, scroller } = observeSession(t, async () => {
    return new Response(null, { status: 503 })
  })
  await form.set('requireDwell', false)
  await setImmediate()
  assert.deepEqual(receipts(), [0])
  binding.eventSource.set({ entries: [ended(1)] })
  scroller.scrollHeight += 500
  runFrame()
  runFrame()
  t.mock.timers.tick(2000)
  assert.deepEqual(receipts(), [0])
  scroller.scrollTop += 500
  for (const onScroll of scroller.listeners.get('scroll') ?? []) onScroll()
  assert.deepEqual(receipts(), [0, 1])
})

test('a new completion retires a pending request and a permanent HTTP error stops retries', async t => {
  const first = Promise.withResolvers<Response>()
  const signals: Array<AbortSignal | null | undefined> = []
  const { binding, ended, receipts } = observeSession(t, async options => {
    signals.push(options.signal)
    return signals.length === 1 ? first.promise : new Response(null, { status: 403 })
  })
  t.mock.timers.tick(1100)
  binding.eventSource.set({ entries: [ended(1)] })
  assert.ok(signals[0]?.aborted)
  first.reject(new TypeError('late failure'))
  await setImmediate()
  t.mock.timers.tick(900)
  assert.deepEqual(receipts(), [0])
  t.mock.timers.tick(200)
  await setImmediate()
  t.mock.timers.tick(60_000)
  assert.deepEqual(receipts(), [0, 1])
})

for (const stop of ['switch', 'dispose', 'pagehide', 'read']) {
  test(`cancel a scheduled retry on ${stop}`, async t => {
    const { ctx, sessionsList, setUnread, runFrame, receipts } = observeSession(t, async () => new Response(null, { status: 503 }))
    t.mock.timers.tick(1100)
    await setImmediate()
    const cancel = t.mock.method(window, 'clearTimeout')
    if (stop === 'switch') sessionsList.set({ phase: 'ready', ids: [], byId: {} })
    if (stop === 'dispose') ctx.disposeSync()
    if (stop === 'pagehide') window.dispatchEvent(new Event('pagehide'))
    if (stop === 'read') setUnread(false)
    assert.equal(cancel.mock.callCount(), 1)
    t.mock.timers.tick(60_000)
    assert.deepEqual(receipts(), [0])
    if (stop === 'pagehide') {
      window.dispatchEvent(new Event('pageshow'))
      runFrame()
      runFrame()
      t.mock.timers.tick(900)
      assert.deepEqual(receipts(), [0])
      t.mock.timers.tick(200)
      assert.deepEqual(receipts(), [0, 0])
    }
  })
}
