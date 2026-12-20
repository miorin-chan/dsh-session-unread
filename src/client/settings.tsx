/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and native `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import {
  Button,
  IconChevronDownOutlineRegular,
  IconClockOutlineMedium,
  IconMailReadOutlineMedium,
  IconRefreshOutlineRegular,
  IconSaveOutlineMedium,
  IconSendOutlineMedium,
  Input,
  Menu,
  StateDot,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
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
  READ_RULES,
  isReadRule,
  normalizeConfig,
  parseDwellSeconds,
  ruleUsesDwell,
  type ReadRule,
  type UnreadConfig,
} from '../lib/protocol.js'
import type { LabelKey } from './labels.js'

export interface SettingsInjected {
  readonly form: ConfigForm<UnreadConfig>
}

type SettingsProps = PluginConfigViewProps & InjectFace<SettingsInjected> & PropsLocale<typeof ENTRY_ID>

const RULE_LABEL_KEY: Readonly<Record<ReadRule, LabelKey>> = {
  'bottom-and-dwell': 'ruleBottomAndDwell',
  'bottom-or-dwell': 'ruleBottomOrDwell',
  'bottom': 'ruleBottom',
  'dwell': 'ruleDwell',
  'manual': 'ruleManual',
  'immediate': 'ruleImmediate',
}

const RULE_HINT_KEY: Readonly<Record<ReadRule, LabelKey>> = {
  'bottom-and-dwell': 'ruleHintBottomAndDwell',
  'bottom-or-dwell': 'ruleHintBottomOrDwell',
  'bottom': 'ruleHintBottom',
  'dwell': 'ruleHintDwell',
  'manual': 'ruleHintManual',
  'immediate': 'ruleHintImmediate',
}

const EXTRA_STYLES = `
[data-knobs-scope="${PACKAGE_NAME}"] .dshsu-select-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: min(240px, 100%);
  min-width: 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dshsu-select-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dshsu-select-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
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
  const saveRule = useKnobSave<ReadRule>(next => form.set('readRule', next))
  const saveDwell = useKnobSave<number>(next => form.set('dwellSeconds', next))
  const saveReply = useKnobSave<boolean>(next => form.set('clearOnReply', next))

  const activePersist = savePersist.pending ?? config.persistUnread
  const activeRule = saveRule.pending ?? config.readRule
  const activeDwell = saveDwell.pending ?? config.dwellSeconds
  const activeReply = saveReply.pending ?? config.clearOnReply

  const [ruleOpen, setRuleOpen] = useState(false)
  const [dwellDraft, setDwellDraft] = useState(() => String(activeDwell))
  const [dwellInvalid, setDwellInvalid] = useState(false)

  useEffect(() => {
    setDwellDraft(String(activeDwell))
    setDwellInvalid(false)
  }, [activeDwell])

  const persistId = useId()
  const ruleId = useId()
  const dwellId = useId()
  const replyId = useId()

  const persistBusy = savePersist.pending !== undefined || status === 'loading'
  const ruleBusy = saveRule.pending !== undefined || status === 'loading'
  const dwellBusy = saveDwell.pending !== undefined || status === 'loading'
  const replyBusy = saveReply.pending !== undefined || status === 'loading'

  const persistFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: savePersist.pending !== undefined,
    failed: savePersist.failed,
  })
  const ruleFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveRule.pending !== undefined,
    failed: saveRule.failed,
  })
  const dwellFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveDwell.pending !== undefined,
    failed: saveDwell.failed,
  })
  const replyFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveReply.pending !== undefined,
    failed: saveReply.failed,
  })

  const ruleMenuItems = useMemo<MenuEntry[]>(
    () => READ_RULES.map(rule => ({ id: rule, label: t(RULE_LABEL_KEY[rule]) })),
    [t],
  )

  function togglePersist(): void {
    if (!canEdit || savePersist.pending !== undefined) return
    void savePersist.commit(!activePersist)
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

  const showDwell = ruleUsesDwell(activeRule)
  const showReply = activeRule !== 'immediate'
  const dwellRowFeedback = dwellInvalid
    ? { id: `${dwellId}-status`, text: t('dwellInvalid'), tone: 'alert' as const }
    : dwellFeedback === undefined
      ? undefined
      : { id: `${dwellId}-status`, text: t(dwellFeedback), tone: knobsFeedbackTone(dwellFeedback) }

  return (
    <KnobsPanel
      scope={PACKAGE_NAME}
      heading={t('sectionTitle')}
      styles={EXTRA_STYLES}
      data-dsh-session-unread-settings=""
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

      <KnobRow
        aria-busy={ruleBusy || undefined}
        wrap="wide"
        icon={<IconMailReadOutlineMedium size={16} />}
        title={t('ruleTitle')}
        titleFor={ruleId}
        indicator={ruleBusy && <StateDot state="ongoing" size={12} />}
        description={t(RULE_HINT_KEY[activeRule], { seconds: activeDwell })}
        descriptionId={`${ruleId}-help`}
        feedback={ruleFeedback === undefined
          ? undefined
          : { id: `${ruleId}-status`, text: t(ruleFeedback), tone: knobsFeedbackTone(ruleFeedback) }}
        control={
          <Menu
            open={ruleOpen}
            onClose={() => { setRuleOpen(false) }}
            portal
            align="end"
            autoFocus
            selectedId={activeRule}
            items={ruleMenuItems}
            onSelect={(next) => {
              setRuleOpen(false)
              if (!canEdit || !isReadRule(next) || next === config.readRule) return
              void saveRule.commit(next)
            }}
            anchor={
              <Button
                id={ruleId}
                variant="outline"
                size="sm"
                className="dshsu-select-trigger"
                disabled={!canEdit || saveRule.pending !== undefined}
                aria-haspopup="menu"
                aria-expanded={ruleOpen}
                aria-describedby={`${ruleId}-help${ruleFeedback === undefined ? '' : ` ${ruleId}-status`}`}
                onClick={() => { setRuleOpen(open => !open) }}
              >
                <span className="dshsu-select-label">{t(RULE_LABEL_KEY[activeRule])}</span>
                <IconChevronDownOutlineRegular size={12} className="dshsu-select-chevron" aria-hidden="true" />
              </Button>
            }
          />
        }
      />

      {showDwell && (
        <KnobRow
          aria-busy={dwellBusy || undefined}
          align="start"
          wrap="wide"
          icon={<IconClockOutlineMedium size={16} />}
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

      {showReply && (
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
      )}
    </KnobsPanel>
  )
}

export function UnreadSettingsPanel(props: SettingsProps) {
  if (props.view === 'summary') return null
  return <SettingsBody form={props.form} t={props.t} />
}
