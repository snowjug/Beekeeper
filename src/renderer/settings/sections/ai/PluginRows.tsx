import { useCallback, useEffect, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { SettingRow, ToggleRow } from '@renderer/components/forms';
import type { PluginList, PluginRow } from '@shared/hive/plugins/view';
import { useController, useView } from '../../context';
import { InlineNotice } from '../../ui/InlineNotice';
import { useRestrictiveSetting } from './restrictive';

const STANDING = {
  approved: 'Approved.',
  new: 'Not approved yet.',
  changed: 'Changed since you approved it: approve it again to use it.',
} as const;

/** What a row says of a plug-in: how it stands, what it says of itself (its own words), and the sites that it asks. */
function about(plugin: PluginRow): string {
  if (plugin.status === 'invalid') return `Cannot be used: ${plugin.problem}`;
  return `${STANDING[plugin.status]} ${plugin.description} Asks ${plugin.hosts.join(', ')}. Tools: ${plugin.tools.join(', ')}.`;
}

/**
 * The plug-ins of agent tools (AG-17): the switch, and how each plug-in of the plug-ins folder stands. This page only names a plug-in: approving one asks the main process, which shows all of it in a
 * window of Windows.
 */
export function PluginRows() {
  const { ai } = useView();
  const plugins = useRestrictiveSetting('agentPlugins');
  const controller = useController();
  const [list, setList] = useState<PluginList | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ id: string; message: string } | null>(null);
  const [unread, setUnread] = useState(false);
  const on = ai.agentPlugins;

  const load = useCallback(async (): Promise<void> => {
    const found = await controller.run('Could not read the plug-ins', (bridge) =>
      bridge.invoke('plugins:list'),
    );
    setUnread(found === undefined);
    if (found !== undefined) setList(found);
  }, [controller]);

  useEffect(() => {
    if (on) void load();
  }, [on, load]);

  if (!on && !ai.agentEnabled && !plugins.notice) return null;

  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setRefused(null);
    await work();
    await load();
    setBusy(false);
  };
  const approve = (id: string): Promise<void> =>
    act(async () => {
      const answer = await controller.run('Could not approve the plug-in', (bridge) =>
        bridge.invoke('plugins:approve', { id }),
      );
      if (answer?.state === 'refused') setRefused({ id, message: answer.message });
    });
  const revoke = (id: string): Promise<void> =>
    act(async () => {
      await controller.run('Could not remove the approval', (bridge) =>
        bridge.invoke('plugins:revoke', { id }),
      );
    });

  // A refusal is said beside the plug-in that was refused, where the button was pressed; above the list only when that row is not there any more (c-ui 145934 F1).
  const refusal = (
    <InlineNotice tone="warning" live>
      {refused?.message}
    </InlineNotice>
  );
  const rowGone =
    refused !== null && list?.plugins.every((plugin) => plugin.id !== refused.id) !== false;

  return (
    <>
      <ToggleRow
        label="Let tasks use plug-ins"
        description="Tools that ask websites. You approve each one."
        more="A plug-in adds tools that ask a website for an answer, such as the weather or an exchange rate. It is a list of addresses in a file, and no program of it runs. You approve each one here first, in a window of Windows that shows all of it, and you are asked about each request, with the whole address, before it is sent. What a site answers is read as data. Off, no task uses one."
        checked={on}
        onChange={plugins.change}
        below={
          <>
            {plugins.notice}
            {on && !ai.agentEnabled ? (
              <InlineNotice tone="warning">
                Plug-ins are only used by a task that Beekeeper plans: switch on “Plan tasks” too.
              </InlineNotice>
            ) : null}
            {rowGone ? refusal : null}
            {/* The toast goes, and without a list there is nothing else to try again with. */}
            {on && unread ? (
              <InlineNotice
                tone="warning"
                live
                action={
                  <Button size="sm" variant="ghost" onClick={() => void load()}>
                    Try again
                  </Button>
                }
              >
                Beekeeper could not read the plug-ins folder.
              </InlineNotice>
            ) : null}
          </>
        }
      />
      {on && list !== null ? (
        <>
          <SettingRow
            label="Plug-ins folder"
            description={
              <>
                <span data-selectable="true" className="[overflow-wrap:anywhere]">
                  {list.folder}
                </span>
                {list.plugins.length === 0 ? ' No plug-ins in it yet.' : null}
              </>
            }
            more={
              list.plugins.length === 0
                ? 'It holds no plug-in: each is a folder of its own with a plugin.json in it.'
                : undefined
            }
          >
            <div className="flex gap-2">
              <Button
                size="sm"
                icon="folder"
                onClick={() =>
                  void controller.run('Could not open the folder', (bridge) =>
                    bridge.invoke('plugins:openFolder'),
                  )
                }
              >
                Open folder
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void load()}>
                Look again
              </Button>
            </div>
          </SettingRow>
          {list.plugins.map((plugin) => (
            <SettingRow
              key={plugin.id}
              label={plugin.status === 'invalid' ? plugin.id : `${plugin.name} (${plugin.id})`}
              description={about(plugin)}
              below={refused?.id === plugin.id ? refusal : undefined}
            >
              {plugin.status === 'approved' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Remove the approval of ${plugin.name}`}
                  onClick={() => void revoke(plugin.id)}
                >
                  Remove approval
                </Button>
              ) : plugin.status === 'invalid' ? null : (
                <Button
                  size="sm"
                  disabled={busy}
                  aria-label={`Approve ${plugin.name}`}
                  onClick={() => void approve(plugin.id)}
                >
                  Approve…
                </Button>
              )}
            </SettingRow>
          ))}
        </>
      ) : null}
    </>
  );
}
