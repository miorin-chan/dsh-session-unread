/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and native `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react'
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
  knobsFeedbackKey,
  knobsFeedbackTone,
  useKnobSave,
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
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { status, value, writable } = snapshot

  const config = normalizeConfig(value)
  const canEdit = status === 'ready' && writable

  const savePersist = useKnobSave<boolean>(next => form.set('persistUnread', next))
  const saveRequireDwell = useKnobSave<boolean>(next => form.set('requireDwell', next))
  const saveDwell = useKnobSave<number>(next => form.set('dwellSeconds', next))
  const saveRequireBottom = useKnobSave<boolean>(next => form.set('requireBottom', next))
  const saveReply = useKnobSave<boolean>(next => form.set('clearOnReply', next))

  const activePersist = savePersist.pending ?? config.persistUnread
  const activeRequireDwell = saveRequireDwell.pending ?? config.requireDwell
  const activeDwell = saveDwell.pending ?? config.dwellSeconds
  const activeRequireBottom = saveRequireBottom.pending ?? config.requireBottom
  const activeReply = saveReply.pending ?? config.clearOnReply

  const [dwellDraft, setDwellDraft] = useState(() => String(activeDwell))
  const [dwellInvalid, setDwellInvalid] = useState(false)

  useEffect(() => {
    setDwellDraft(String(activeDwell))
    setDwellInvalid(false)
  }, [activeDwell])

  const persistId = useId()
  const requireDwellId = useId()
  const dwellId = useId()
  const requireBottomId = useId()
  const replyId = useId()

  const persistBusy = savePersist.pending !== undefined || status === 'loading'
  const requireDwellBusy = saveRequireDwell.pending !== undefined || status === 'loading'
  const dwellBusy = saveDwell.pending !== undefined || status === 'loading'
  const requireBottomBusy = saveRequireBottom.pending !== undefined || status === 'loading'
  const replyBusy = saveReply.pending !== undefined || status === 'loading'

  const persistFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: savePersist.pending !== undefined,
    failed: savePersist.failed,
  })
  const requireDwellFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveRequireDwell.pending !== undefined,
    failed: saveRequireDwell.failed,
  })
  const dwellFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveDwell.pending !== undefined,
    failed: saveDwell.failed,
  })
  const requireBottomFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveRequireBottom.pending !== undefined,
    failed: saveRequireBottom.failed,
  })
  const replyFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveReply.pending !== undefined,
    failed: saveReply.failed,
  })

  function togglePersist(): void {
    if (!canEdit || savePersist.pending !== undefined) return
    void savePersist.commit(!activePersist)
  }

  function toggleRequireDwell(): void {
    if (!canEdit || saveRequireDwell.pending !== undefined) return
    void saveRequireDwell.commit(!activeRequireDwell)
  }

  function toggleRequireBottom(): void {
    if (!canEdit || saveRequireBottom.pending !== undefined) return
    void saveRequireBottom.commit(!activeRequireBottom)
  }

  function toggleReply(): void {
    if (!canEdit || saveReply.pending !== undefined) return
    void saveReply.commit(!activeReply)
  }

  function commitDwell(raw: string): void {
    if (!canEdit) return
    const parsed = parseDwellSeconds(raw)
    if (parsed === undefined) {
      setDwellInvalid(true)
      return
    }
    setDwellInvalid(false)
    setDwellDraft(String(parsed))
    if (parsed === config.dwellSeconds) return
    void saveDwell.commit(parsed)
  }

  function resetDwell(): void {
    if (!canEdit || saveDwell.pending !== undefined) return
    setDwellInvalid(false)
    setDwellDraft(String(DEFAULT_DWELL_SECONDS))
    if (config.dwellSeconds === DEFAULT_DWELL_SECONDS) return
    void saveDwell.commit(DEFAULT_DWELL_SECONDS)
  }

  const dwellRowFeedback = dwellInvalid
    ? { id: `${dwellId}-status`, text: t('dwellInvalid'), tone: 'alert' as const }
    : dwellFeedback === undefined
      ? undefined
      : { id: `${dwellId}-status`, text: t(dwellFeedback), tone: knobsFeedbackTone(dwellFeedback) }

  const conditionsFeedback = activeRequireDwell || activeRequireBottom
    ? undefined
    : {
      text: t(activeReply ? 'noViewingWithReplyHint' : 'noConditionsManualHint'),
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
          aria-busy={persistBusy || undefined}
          icon={<IconSaveOutlineMedium size={16} />}
          title={t('persistTitle')}
          onTitleClick={togglePersist}
          indicator={persistBusy && <StateDot state="ongoing" size={12} />}
          description={t('persistDesc')}
          descriptionId={`${persistId}-help`}
          feedback={persistFeedback === undefined
            ? undefined
            : { id: `${persistId}-status`, text: t(persistFeedback), tone: knobsFeedbackTone(persistFeedback) }}
          control={
            <Switch
              checked={activePersist}
              label={t('persistTitle')}
              disabled={!canEdit || savePersist.pending !== undefined}
              describedBy={`${persistId}-help${persistFeedback === undefined ? '' : ` ${persistId}-status`}`}
              onChange={(next) => {
                if (!canEdit || next === config.persistUnread) return
                void savePersist.commit(next)
              }}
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
          aria-busy={requireDwellBusy || undefined}
          icon={<IconClockOutlineMedium size={16} />}
          title={t('requireDwellTitle')}
          onTitleClick={toggleRequireDwell}
          indicator={requireDwellBusy && <StateDot state="ongoing" size={12} />}
          description={t('requireDwellDesc')}
          descriptionId={`${requireDwellId}-help`}
          feedback={requireDwellFeedback === undefined
            ? undefined
            : { id: `${requireDwellId}-status`, text: t(requireDwellFeedback), tone: knobsFeedbackTone(requireDwellFeedback) }}
          control={
            <Switch
              checked={activeRequireDwell}
              label={t('requireDwellTitle')}
              disabled={!canEdit || saveRequireDwell.pending !== undefined}
              describedBy={`${requireDwellId}-help${requireDwellFeedback === undefined ? '' : ` ${requireDwellId}-status`}`}
              onChange={(next) => {
                if (!canEdit || next === config.requireDwell) return
                void saveRequireDwell.commit(next)
              }}
            />
          }
        />

        {activeRequireDwell && (
          <KnobRow
            aria-busy={dwellBusy || undefined}
            align="start"
            wrap="wide"
            icon={<IconAlarmClockOutlineMedium size={16} />}
            title={t('dwellTitle')}
            titleFor={dwellId}
            indicator={dwellBusy && <StateDot state="ongoing" size={12} />}
            description={t('dwellDesc')}
            descriptionId={`${dwellId}-help`}
            feedback={dwellRowFeedback}
            control={
              <div className={KNOBS_INPUT_GROUP_CLASS}>
                <Input
                  id={dwellId}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  className="dshsu-dwell-input"
                  value={dwellDraft}
                  disabled={!canEdit || saveDwell.pending !== undefined}
                  aria-invalid={dwellInvalid || undefined}
                  aria-valuemin={MIN_DWELL_SECONDS}
                  aria-valuemax={MAX_DWELL_SECONDS}
                  aria-describedby={`${dwellId}-help${dwellRowFeedback === undefined ? '' : ` ${dwellId}-status`}`}
                  onChange={(event) => {
                    const next = event.currentTarget.value
                    setDwellDraft(next)
                    setDwellInvalid(next.trim() !== '' && parseDwellSeconds(next) === undefined)
                  }}
                  onBlur={() => { commitDwell(dwellDraft) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitDwell(dwellDraft)
                    } else if (event.key === 'Escape') {
                      setDwellDraft(String(activeDwell))
                      setDwellInvalid(false)
                    }
                  }}
                />
                <span className="dshsu-dwell-unit" aria-hidden="true">{t('dwellUnit')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={KNOBS_RESET_BUTTON_CLASS}
                  title={t('dwellReset', { seconds: DEFAULT_CONFIG.dwellSeconds })}
                  aria-label={t('dwellReset', { seconds: DEFAULT_CONFIG.dwellSeconds })}
                  disabled={!canEdit || saveDwell.pending !== undefined || (activeDwell === DEFAULT_DWELL_SECONDS && !dwellInvalid)}
                  onClick={resetDwell}
                >
                  <IconRefreshOutlineRegular size={14} aria-hidden="true" />
                </Button>
              </div>
            }
          />
        )}

        <KnobRow
          aria-busy={requireBottomBusy || undefined}
          icon={<IconMailReadOutlineMedium size={16} />}
          title={t('requireBottomTitle')}
          onTitleClick={toggleRequireBottom}
          indicator={requireBottomBusy && <StateDot state="ongoing" size={12} />}
          description={t('requireBottomDesc')}
          descriptionId={`${requireBottomId}-help`}
          feedback={requireBottomFeedback === undefined
            ? undefined
            : { id: `${requireBottomId}-status`, text: t(requireBottomFeedback), tone: knobsFeedbackTone(requireBottomFeedback) }}
          control={
            <Switch
              checked={activeRequireBottom}
              label={t('requireBottomTitle')}
              disabled={!canEdit || saveRequireBottom.pending !== undefined}
              describedBy={`${requireBottomId}-help${requireBottomFeedback === undefined ? '' : ` ${requireBottomId}-status`}`}
              onChange={(next) => {
                if (!canEdit || next === config.requireBottom) return
                void saveRequireBottom.commit(next)
              }}
            />
          }
        />

        <KnobRow
          aria-busy={replyBusy || undefined}
          icon={<IconSendOutlineMedium size={16} />}
          title={t('replyTitle')}
          onTitleClick={toggleReply}
          indicator={replyBusy && <StateDot state="ongoing" size={12} />}
          description={t('replyDesc')}
          descriptionId={`${replyId}-help`}
          feedback={replyFeedback === undefined
            ? undefined
            : { id: `${replyId}-status`, text: t(replyFeedback), tone: knobsFeedbackTone(replyFeedback) }}
          control={
            <Switch
              checked={activeReply}
              label={t('replyTitle')}
              disabled={!canEdit || saveReply.pending !== undefined}
              describedBy={`${replyId}-help${replyFeedback === undefined ? '' : ` ${replyId}-status`}`}
              onChange={(next) => {
                if (!canEdit || next === config.clearOnReply) return
                void saveReply.commit(next)
              }}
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
