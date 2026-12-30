import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { ENTRY_ID, PACKAGE_NAME, type UnreadConfig } from '../lib/protocol.js'
import { LABELS, type LabelKey } from './labels.js'
import { installReadObserver } from './observer.js'
import { UnreadSettingsPanel, type SettingsInjected } from './settings.js'

const CONFIG_SLOT = 'plugins.bundle.config'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    [ENTRY_ID]: LabelKey
  }
}

export const inject = [
  'locale',
  'slots',
  'sessions',
  'uiSession',
  'uiSession:sessionStatus',
  'layout',
  'configForms',
] satisfies (keyof Context)[]

type PluginContext = Pick<Context, (typeof inject)[number] | 'effect'>

export function apply(ctx: PluginContext): void {
  const form = ctx.configForms.get<UnreadConfig>(ENTRY_ID)
  const settingsInjected: SettingsInjected = { form }

  ctx.effect(() => ctx.locale.register(ENTRY_ID, LABELS), 'session-unread: register locale')
  ctx.effect(() => installReadObserver(ctx, form), 'session-unread: observe read conditions')
  ctx.effect(() => ctx.slots.inject(CONFIG_SLOT, () => ctx.slots.register({
    name: CONFIG_SLOT,
    key: PACKAGE_NAME,
    locale: ENTRY_ID,
    inject: () => settingsInjected,
  }, UnreadSettingsPanel)), 'session-unread: register settings panel')
}
