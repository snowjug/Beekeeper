/**
 * The plug-ins as Settings > AI shows them (AG-17). A page names a plug-in by the name of its folder and by nothing else: what is approved is read again by the main process and shown in a window of
 * Windows.
 */
export type PluginRow =
  | {
      id: string;
      /** `changed`: it was approved, and its plugin.json is not what was approved any more. */
      status: 'approved' | 'new' | 'changed';
      name: string;
      description: string;
      hosts: string[];
      tools: string[];
    }
  | { id: string; status: 'invalid'; problem: string };

export interface PluginList {
  /** Where plug-ins are put, each in a folder of its own with its plugin.json. */
  folder: string;
  plugins: PluginRow[];
}

export type PluginApproval =
  { state: 'approved' } | { state: 'cancelled' } | { state: 'refused'; message: string };
