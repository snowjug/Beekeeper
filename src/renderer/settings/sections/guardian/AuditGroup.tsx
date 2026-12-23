import { useCallback, useEffect, useState } from 'react';
import type { AuditEntry, AuditStatus, AuditVerification } from '@shared/guardian/audit';
import { Button } from '@renderer/components/Button';
import { SettingRow, SettingsGroup, StatusPill } from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { formatBytes } from '@renderer/lib/format';
import { useController } from '../../context';
import { describeEntry, type EntryView } from '../../lib/audit';
import { pluralize } from '../../lib/format';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { InlineNotice } from '../../ui/InlineNotice';

const ENTRY_LIMIT = 30;

const TONE_CLASS: Record<EntryView['tone'], string> = {
  neutral: 'text-fg',
  success: 'text-success',
  warning: 'text-warning-text',
  danger: 'text-danger',
};

function statusText(status: AuditStatus): string {
  if (status.entries === 0) return 'Nothing has been recorded yet.';
  const newest =
    status.lastAt === null
      ? ''
      : ` The newest is from ${new Date(status.lastAt).toLocaleString()}.`;
  return `${pluralize(status.entries, 'entry', 'entries')} in ${pluralize(status.files, 'file')}, ${formatBytes(status.bytes)}.${newest}`;
}

/** The tamper-evident audit log: the newest entries, a check of the chain and a way to start again. */
export function AuditGroup() {
  const controller = useController();
  const [data, setData] = useState<{ entries: AuditEntry[]; status: AuditStatus } | null>(null);
  const [failed, setFailed] = useState(false);
  const [verification, setVerification] = useState<AuditVerification | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setData(await controller.bridge.invoke('guardian:audit', { limit: ENTRY_LIMIT }));
      setFailed(false);
    } catch (error) {
      controller.report('guardian:audit', error);
      setFailed(true);
    }
  }, [controller]);

  useEffect(() => {
    void load();
  }, [load]);

  const verify = async (): Promise<void> => {
    const result = await controller.run('Could not check the audit log', (bridge) =>
      bridge.invoke('guardian:verifyAudit'),
    );
    if (result !== undefined) setVerification(result);
  };

  const clear = async (): Promise<void> => {
    const result = await controller.run('Could not clear the audit log', (bridge) =>
      bridge.invoke('guardian:clearAudit'),
    );
    // A clear that stopped may have taken part of the log: what was checked before is out of date, and the screen says
    // what the log says now.
    setVerification(null);
    if (result !== undefined) showToast({ title: 'Audit log cleared', tone: 'success' });
    await load();
  };

  const status = data?.status ?? null;

  return (
    <SettingsGroup
      title="Audit log"
      footer="Tamper-evident. Kept on this PC."
      more="Every entry carries the hash of the one before it, so changing, removing or adding an entry breaks the chain and “Check” says where. It stays on this PC (in the audit folder of your Beekeeper data), secrets are redacted, and clearing it deletes it for good."
    >
      <SettingRow
        label="Record of what Beekeeper’s agents did"
        status={
          status === null ? undefined : status.healthy ? (
            <StatusPill tone="success">Intact at start</StatusPill>
          ) : (
            <StatusPill tone="danger">Failed its check</StatusPill>
          )
        }
        description={
          failed
            ? 'The audit log could not be read right now.'
            : status === null
              ? 'Reading...'
              : statusText(status)
        }
        below={
          status !== null && !status.healthy && status.problem !== null ? (
            <InlineNotice tone="danger">
              {status.problem} Clearing the log starts a new one.
            </InlineNotice>
          ) : undefined
        }
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" icon="refresh" onClick={() => void load()}>
            Refresh
          </Button>
          <Button size="sm" icon="check" onClick={() => void verify()}>
            Check
          </Button>
          <ConfirmButton
            label="Clear log"
            confirmLabel="Yes, clear it"
            icon="trash-can"
            disabled={status === null || (status.entries === 0 && status.healthy)}
            onConfirm={clear}
          />
        </div>
      </SettingRow>

      {verification === null ? null : (
        <div className="px-4 py-3">
          {verification.ok ? (
            <InlineNotice tone="success" live>
              The chain is intact: {pluralize(verification.entries, 'entry', 'entries')}
              {verification.firstSeq === null || verification.lastSeq === null
                ? ''
                : `, numbered ${verification.firstSeq} to ${verification.lastSeq}`}
              .
            </InlineNotice>
          ) : (
            <InlineNotice tone="danger">
              {verification.message}
              {verification.file === ''
                ? ''
                : ` (${verification.file}${verification.line > 0 ? `, line ${verification.line}` : ''})`}
            </InlineNotice>
          )}
        </div>
      )}

      {data === null || data.entries.length === 0 ? null : (
        <ol aria-label="Newest audit entries" className="divide-y divide-line">
          {data.entries.map((entry) => {
            const view = describeEntry(entry);
            return (
              <li key={entry.seq} className="flex gap-3 px-4 py-2.5">
                <span className="w-[118px] shrink-0 text-[12px] leading-5 text-fg-muted tabular-nums">
                  {view.when}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`block text-[13.5px] leading-5 font-medium [overflow-wrap:anywhere] ${TONE_CLASS[view.tone]}`}
                  >
                    {view.what}
                  </span>
                  {view.detail === '' ? null : (
                    <span className="block text-[12.5px] leading-[18px] text-fg-muted [overflow-wrap:anywhere]">
                      {view.detail}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </SettingsGroup>
  );
}
