import { useCallback, useEffect, useState } from 'react';
import type { UsageSummary } from '@shared/ai/usage';
import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { useController, useSetter, useView } from '../../context';
import {
  describeUsage,
  formatLimit,
  formatMonth,
  hasModels,
  limitNote,
  parseLimit,
  unpricedCloudModels,
  usageRows,
} from '../../lib/routing';
import { TextField } from '../../ui/fields';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { InlineNotice } from '../../ui/InlineNotice';

/** A monthly limit for what cloud models may cost, and what each model has used this month. */
export function SpendingCard() {
  const controller = useController();
  const { ai } = useView();
  const setAi = useSetter('ai');
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setSummary(await controller.bridge.invoke('ai:usage'));
      setFailed(false);
    } catch (error) {
      controller.report('ai:usage', error);
      setFailed(true);
    }
  }, [controller]);

  // The summary is read when the card opens and on "Refresh": the limit comes from the settings, so it needs no new read.
  useEffect(() => {
    void load();
  }, [load]);

  const clear = async (): Promise<void> => {
    const result = await controller.run('Could not clear the usage', (bridge) =>
      bridge.invoke('ai:clearUsage'),
    );
    if (result === undefined) return;
    setSummary(result);
    // What was read before is not what is on the page any more: the clearing was answered with the count as it is now.
    setFailed(false);
    showToast({ title: 'Usage cleared', tone: 'success' });
  };

  const note = summary === null ? null : limitNote(ai.monthlyLimitUsd, summary.total.costUsd);
  const unpriced = ai.monthlyLimitUsd === null ? [] : unpricedCloudModels(ai);
  const rows = summary === null ? [] : usageRows(summary, ai);

  // With no model and no limit the group is there only while something was counted, in this month or an earlier one (what
  // is kept outlives the models and the month, and has to stay where it can be looked at and cleared), or the count
  // cannot be read.
  const counted =
    summary !== null &&
    (summary.stored || summary.total.requests > 0 || summary.byProvider.length > 0);
  if (!hasModels(ai) && ai.monthlyLimitUsd === null && !failed && !counted) return null;

  return (
    <SettingsGroup
      title="Spending and usage"
      footer="Costs are estimates."
      more="Only counts are kept, on this PC: never what you asked or what the model answered. The cost is an estimate from the prices you entered; what the provider charges is what counts."
    >
      <SettingRow
        stacked
        label="Monthly limit (US dollars)"
        description="Empty: no limit. 0: no cloud models."
        more="Once the estimate for the month reaches this amount, cloud models are not asked until next month. Leave it empty for no limit; 0 stops every cloud model. Models on this PC cost nothing and are always asked."
        below={
          note === null && unpriced.length === 0 ? undefined : (
            <div className="flex flex-col gap-2">
              {note === null ? null : <InlineNotice tone={note.tone}>{note.text}</InlineNotice>}
              {unpriced.length === 0 ? null : (
                <InlineNotice tone="warning">
                  {unpriced.join(', ')} {unpriced.length === 1 ? 'has' : 'have'} no price, so{' '}
                  {unpriced.length === 1 ? 'it' : 'they'} cannot be counted against the limit and{' '}
                  {unpriced.length === 1 ? 'is' : 'are'} not asked while it is set. Add the price,
                  or empty the limit.
                </InlineNotice>
              )}
            </div>
          )
        }
      >
        <TextField
          mono
          label="Monthly spending limit in US dollars"
          value={formatLimit(ai.monthlyLimitUsd)}
          placeholder="No limit"
          // Saved when the field is left or Enter is pressed, never half-typed: "5" on the way to "500" would be a limit.
          debounceMs={0}
          validate={(value) => {
            const parsed = parseLimit(value);
            return parsed.ok ? null : parsed.message;
          }}
          onCommit={(value) => {
            const parsed = parseLimit(value);
            if (parsed.ok) setAi('monthlyLimitUsd', parsed.limit);
          }}
        />
      </SettingRow>
      <SettingRow
        label={summary === null ? 'This month' : `This month: ${formatMonth(summary.month)}`}
        description={
          failed
            ? 'The usage could not be read right now.'
            : summary === null
              ? 'Reading...'
              : summary.total.requests === 0
                ? summary.stored
                  ? 'Nothing has been used this month. What earlier months counted is kept until you clear it.'
                  : 'Nothing has been used yet.'
                : describeUsage(summary.total, 'cloud')
        }
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" icon="refresh" onClick={() => void load()}>
            Refresh
          </Button>
          <ConfirmButton
            label="Clear usage"
            confirmLabel="Yes, clear it"
            icon="trash-can"
            disabled={summary === null || !summary.stored}
            onConfirm={clear}
          />
        </div>
      </SettingRow>
      {rows.map((row) => (
        <SettingRow key={row.id} label={row.label} description={row.text} />
      ))}
    </SettingsGroup>
  );
}
