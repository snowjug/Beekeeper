/** IPC schemas of the plug-ins of agent tools. */
import { z } from 'zod';
import { PLUGIN_ID } from '../../hive/plugins/manifest';
import type { PluginApproval, PluginList } from '../../hive/plugins/view';

const out = <T>() => z.custom<T>();

const plugin = z.strictObject({ id: z.string().regex(PLUGIN_ID) });

export const pluginsInvokeSchemas = {
  'plugins:list': { input: z.void(), output: out<PluginList>() },
  'plugins:approve': { input: plugin, output: out<PluginApproval>() },
  'plugins:revoke': { input: plugin, output: z.void() },
  'plugins:openFolder': { input: z.void(), output: z.void() },
};
