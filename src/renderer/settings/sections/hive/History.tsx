import type { ActivitySnapshot } from '@shared/hive/activity';
import { isTaskFinished } from '@shared/hive/task';
import {
  averageMs,
  successRate,
  type RoleStats,
  type TaskHistoryRecord,
} from '@shared/hive/monitor';
import { SettingRow, SettingsGroup } from '@renderer/components/forms';
import { useView } from '../../context';
import { formatWhen } from '../../lib/audit';
import { formatPercent, pluralize } from '../../lib/format';
import { costText, durationText, roleName, tokensText } from '../../lib/hive';
import { ConfirmButton } from '../../ui/ConfirmButton';
import { TaskPill } from './RightNow';

const NONE = '—';

const COLUMNS = ['Who', 'Taken', 'Finished well', 'Average time', 'Steps', 'Tokens', 'Cost'];

function RoleRow({ stats, name }: { stats: RoleStats; name: string }) {
  const rate = successRate(stats);
  return (
    <tr className="border-t border-line align-top">
      <th scope="row" className="px-3 py-2 text-left font-medium text-fg [overflow-wrap:anywhere]">
        {name}
      </th>
      <td className="px-3 py-2">
        {pluralize(stats.tasks, stats.role === 'queen' ? 'task' : 'part')}
      </td>
      <td className="px-3 py-2">{rate === null ? NONE : formatPercent(rate)}</td>
      <td className="px-3 py-2">{durationText(averageMs(stats))}</td>
      <td className="px-3 py-2">{stats.steps}</td>
      <td className="px-3 py-2">{tokensText(stats.usage)}</td>
      <td className="px-3 py-2">{costText(stats.usage)}</td>
    </tr>
  );
}

/** How each role did over every task that is kept: the Queen over each task, a bee over each part that it took. A bee that the user made is named from their settings, as the record keeps no name. */
function RolesTable({ roles }: { roles: readonly RoleStats[] }) {
  const { ai } = useView();
  return (
    <div className="overflow-x-auto px-1 py-1">
      <table className="w-full min-w-[560px] border-collapse text-[12.5px] text-fg-muted tabular-nums">
        <caption className="sr-only">How each part did over the tasks of this session</caption>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column} scope="col" className="px-3 py-2 text-left font-semibold text-fg">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {roles.map((stats) => (
            <RoleRow key={stats.role} stats={stats} name={roleName(stats, ai.customBees)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Recent({ records }: { records: readonly TaskHistoryRecord[] }) {
  return (
    <ul aria-label="Recent tasks" className="flex flex-col divide-y divide-line">
      {records.map((record) => (
        <li
          key={record.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-[12.5px] text-fg-muted"
        >
          <span className="tabular-nums">{formatWhen(new Date(record.endedAt).toISOString())}</span>
          <TaskPill state={record.state} />
          <span>{durationText(record.endedAt - record.startedAt)}</span>
          <span>{pluralize(record.steps, 'step')}</span>
          <span>
            {record.agents.length === 0 ? 'no bees' : pluralize(record.agents.length, 'bee')}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * How the tasks of this session went (AG-16): for each role how many it took, how well they went, how long, how many steps, how many tokens and what that cost, and the tasks that ended lately. It is
 * numbers and the states of the tasks, kept in memory for the session, and it can be cleared here.
 */
export function HistoryGroup({
  snapshot,
  onClear,
}: {
  snapshot: ActivitySnapshot;
  onClear: () => Promise<void>;
}) {
  const { kept, recording } = snapshot;
  // The tasks that ended and are still listed under Right now go with the clear whether a record of them was made or not (with the history off none is).
  const held = snapshot.tasks.filter((task) => isTaskFinished(task.state)).length;
  return (
    <SettingsGroup
      title="How tasks went"
      footer="Kept only in memory for this session, never written to the disk: the numbers of each task and how it ended, with no word of what you asked or what was said. It is gone when Beekeeper closes. Turning off “Save conversation history” in Privacy stops new records, and a private session keeps none. Times are how long it took, not how long it was busy, and a cost is an estimate at the prices you entered."
    >
      {kept === 0 ? (
        <SettingRow
          label="Nothing recorded yet"
          description={
            recording
              ? 'When a task is over, how it went is recorded here until Beekeeper closes.'
              : 'Nothing is being recorded now.'
          }
        />
      ) : (
        <>
          <RolesTable roles={snapshot.roles} />
          <Recent records={snapshot.recent} />
        </>
      )}
      <SettingRow
        label="Clear the record"
        description="Forgets how the tasks of this session went, and the tasks that ended, which are listed under Right now."
      >
        <ConfirmButton
          label="Clear the record"
          confirmLabel="Yes, clear it"
          icon="trash-can"
          disabled={kept === 0 && held === 0}
          onConfirm={onClear}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
