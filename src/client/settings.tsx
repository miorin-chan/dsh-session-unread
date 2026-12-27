/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and native `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useId } from 'react'
import {
  Button,
  IconAlarmClockOutlineMedium,
  IconClockOutlineMedium,
  IconMailReadOutlineMedium,
  IconRefreshOutlineRegular,
  IconSaveOutlineMedium,
  IconSendOutlineMedium,
  Input,
  StateDot,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  KNOBS_INPUT_GROUP_CLASS,
  KNOBS_RESET_BUTTON_CLASS,
  KnobRow,
  KnobsPanel,
  useKnobConfigForm,
  useKnobField,
  useKnobNumberDraft,
} from '@miorin/dsh-plugin-knobs-ui'
import {
  DEFAULT_CONFIG,
  DEFAULT_DWELL_SECONDS,
  ENTRY_ID,
  MAX_DWELL_SECONDS,
  MIN_DWELL_SECONDS,
  PACKAGE_NAME,
  normalizeConfig,
  parseDwellSeconds,
  type UnreadConfig,
} from '../lib/protocol.js'

export interface SettingsInjected {
  readonly form: ConfigForm<UnreadConfig>
}

type SettingsProps = PluginConfigViewProps & InjectFace<SettingsInjected> & PropsLocale<typeof ENTRY_ID>

const EXTRA_STYLES = `
[data-dsh-session-unread-settings] {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}
[data-dsh-aggregate-member] [data-dsh-session-unread-settings] {
  gap: 12px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dshsu-dwell-input {
  width: 84px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dshsu-dwell-input input {
  font-variant-numeric: tabular-nums;
  text-align: end;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dshsu-dwell-unit {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}
`

function SettingsBody({ form, t }: Omit<SettingsProps, 'view'>) {
  const { status, writable, value: config } = useKnobConfigForm(form, normalizeConfig)

  const persistField = useKnobField({
    value: config.persistUnread,
    status,
    writable,
    save: next => form.set('persistUnread', next),
  })
  const requireDwellField = useKnobField({
    value: config.requireDwell,
    status,
    writable,
    save: next => form.set('requireDwell', next),
  })
  const dwellField = useKnobField({
    value: config.dwellSeconds,
    status,
    writable,
    save: next => form.set('dwellSeconds', next),
  })
  const requireBottomField = useKnobField({
    value: config.requireBottom,
    status,
    writable,
    save: next => form.set('requireBottom', next),
  })
  const replyField = useKnobField({
    value: config.clearOnReply,
    status,
    writable,
    save: next => form.set('clearOnReply', next),
  })

  const dwellDraft = useKnobNumberDraft({
    value: dwellField.value,
    defaultValue: DEFAULT_DWELL_SECONDS,
    canEdit: !dwellField.disabled,
    parse: parseDwellSeconds,
    onCommitValue: (parsed) => {
      void dwellField.commit(parsed)
    },
  })

  const persistId = useId()
  const requireDwellId = useId()
  const dwellId = useId()
  const requireBottomId = useId()
  const replyId = useId()

  const persistFeedback = persistField.rowFeedback(t, `${persistId}-status`)
  const requireDwellFeedback = requireDwellField.rowFeedback(t, `${requireDwellId}-status`)
  const requireBottomFeedback = requireBottomField.rowFeedback(t, `${requireBottomId}-status`)
  const replyFeedback = replyField.rowFeedback(t, `${replyId}-status`)

  const dwellRowFeedback = dwellDraft.invalid
    ? { id: `${dwellId}-status`, text: t('dwellInvalid'), tone: 'alert' as const }
    : dwellField.rowFeedback(t, `${dwellId}-status`)

  const conditionsFeedback = requireDwellField.value || requireBottomField.value
    ? undefined
    : {
      text: t(replyField.value ? 'noViewingWithReplyHint' : 'noConditionsManualHint'),
      tone: 'status' as const,
    }

  return (
    <div data-dsh-session-unread-settings="">
      <KnobsPanel
        scope={PACKAGE_NAME}
        heading={t('sectionTitle')}
        styles={EXTRA_STYLES}
      >
        <KnobRow
          aria-busy={persistField.busy || undefined}
          icon={<IconSaveOutlineMedium size={16} />}
          title={t('persistTitle')}
          onTitleClick={() => { void persistField.commit(!persistField.value) }}
          indicator={persistField.busy && <StateDot state="ongoing" size={12} />}
          description={t('persistDesc')}
          descriptionId={`${persistId}-help`}
          feedback={persistFeedback}
          control={
            <Switch
              checked={persistField.value}
              label={t('persistTitle')}
              disabled={persistField.disabled}
              describedBy={`${persistId}-help${persistFeedback === undefined ? '' : ` ${persistId}-status`}`}
              onChange={(next) => { void persistField.commit(next) }}
            />
          }
        />
      </KnobsPanel>

      <KnobsPanel
        scope={PACKAGE_NAME}
        heading={t('conditionsTitle')}
        keepHeadingInAggregate
        feedback={conditionsFeedback}
        data-dsh-session-unread-conditions=""
      >
        <KnobRow
          aria-busy={requireDwellField.busy || undefined}
          icon={<IconClockOutlineMedium size={16} />}
          title={t('requireDwellTitle')}
          onTitleClick={() => { void requireDwellField.commit(!requireDwellField.value) }}
          indicator={requireDwellField.busy && <StateDot state="ongoing" size={12} />}
          description={t('requireDwellDesc')}
          descriptionId={`${requireDwellId}-help`}
          feedback={requireDwellFeedback}
          control={
            <Switch
              checked={requireDwellField.value}
              label={t('requireDwellTitle')}
              disabled={requireDwellField.disabled}
              describedBy={`${requireDwellId}-help${requireDwellFeedback === undefined ? '' : ` ${requireDwellId}-status`}`}
              onChange={(next) => { void requireDwellField.commit(next) }}
            />
          }
        />

        {requireDwellField.value && (
          <KnobRow
            aria-busy={dwellField.busy || undefined}
            align="start"
            wrap="wide"
            icon={<IconAlarmClockOutlineMedium size={16} />}
            title={t('dwellTitle')}
            titleFor={dwellId}
            indicator={dwellField.busy && <StateDot state="ongoing" size={12} />}
            description={t('dwellDesc')}
            descriptionId={`${dwellId}-help`}
            feedback={dwellRowFeedback}
            control={
              <div className={KNOBS_INPUT_GROUP_CLASS}>
                <Input
                  {...dwellDraft.fieldProps}
                  id={dwellId}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  className="dshsu-dwell-input"
                  disabled={dwellField.disabled}
                  aria-invalid={dwellDraft.invalid || undefined}
                  aria-valuemin={MIN_DWELL_SECONDS}
                  aria-valuemax={MAX_DWELL_SECONDS}
                  aria-describedby={`${dwellId}-help${dwellRowFeedback === undefined ? '' : ` ${dwellId}-status`}`}
                />
                <span className="dshsu-dwell-unit" aria-hidden="true">{t('dwellUnit')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={KNOBS_RESET_BUTTON_CLASS}
                  title={t('dwellReset', { seconds: DEFAULT_CONFIG.dwellSeconds })}
                  aria-label={t('dwellReset', { seconds: DEFAULT_CONFIG.dwellSeconds })}
                  disabled={dwellField.disabled || !dwellDraft.canReset}
                  onPointerDown={dwellDraft.preventBlurOnPointerDown}
                  onClick={dwellDraft.resetToDefault}
                >
                  <IconRefreshOutlineRegular size={14} aria-hidden="true" />
                </Button>
              </div>
            }
          />
        )}

        <KnobRow
          aria-busy={requireBottomField.busy || undefined}
          icon={<IconMailReadOutlineMedium size={16} />}
          title={t('requireBottomTitle')}
          onTitleClick={() => { void requireBottomField.commit(!requireBottomField.value) }}
          indicator={requireBottomField.busy && <StateDot state="ongoing" size={12} />}
          description={t('requireBottomDesc')}
          descriptionId={`${requireBottomId}-help`}
          feedback={requireBottomFeedback}
          control={
            <Switch
              checked={requireBottomField.value}
              label={t('requireBottomTitle')}
              disabled={requireBottomField.disabled}
              describedBy={`${requireBottomId}-help${requireBottomFeedback === undefined ? '' : ` ${requireBottomId}-status`}`}
              onChange={(next) => { void requireBottomField.commit(next) }}
            />
          }
        />

        <KnobRow
          aria-busy={replyField.busy || undefined}
          icon={<IconSendOutlineMedium size={16} />}
          title={t('replyTitle')}
          onTitleClick={() => { void replyField.commit(!replyField.value) }}
          indicator={replyField.busy && <StateDot state="ongoing" size={12} />}
          description={t('replyDesc')}
          descriptionId={`${replyId}-help`}
          feedback={replyFeedback}
          control={
            <Switch
              checked={replyField.value}
              label={t('replyTitle')}
              disabled={replyField.disabled}
              describedBy={`${replyId}-help${replyFeedback === undefined ? '' : ` ${replyId}-status`}`}
              onChange={(next) => { void replyField.commit(next) }}
            />
          }
        />
      </KnobsPanel>
    </div>
  )
}

export function UnreadSettingsPanel(props: SettingsProps) {
  if (props.view === 'summary') return null
  return <SettingsBody form={props.form} t={props.t} />
}
