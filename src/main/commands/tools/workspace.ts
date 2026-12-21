import type { Card, CommandResult } from '@shared/cards';
import { parseWorkspace, type ParsedWorkspace } from '@shared/hive/tools/workspaces/grammar';
import type { Workspace } from '@shared/hive/tools/workspaces/model';
import {
  captureFailureCard,
  deletedCard,
  deleteWords,
  listCards,
  lockedCard,
  previewCards,
  refusalCard,
  replaceChangedCard,
  replaceWords,
  savedCard,
  showCards,
  startedCard,
  startFailureCard,
  startWords,
  unknownCard,
} from '../../hive/tools/workspaces/present';
import type { OpenPorts } from '../../hive/tools/workspaces/ports';
import type { FileToolsService } from '../../hive/tools/files/service';
import type {
  AskedAbout,
  CaptureOutcome,
  StartOutcome,
  Workspaces,
} from '../../hive/tools/workspaces/service';
import { defineCommand, type RunContext } from '../types';
import { createCommandEngine } from '../engine';
import { runIntent } from '../runner';

/**
 * Workspaces (TO-11) by the words of the user: "start my writing workspace", "what is in my writing workspace", "list my workspaces", "save my windows as writing", "delete the writing workspace". A workspace
 * is a name for a few apps, files and web pages that are opened together. Starting one, replacing one and deleting one are asked about first, on a card that says what it opens or holds, and what a yes is
 * given to is what was shown: a workspace that was changed since, or a switch that went off and on, is not started by it. The first card of every answer says in our own words what it is about (but for
 * words that are about an app and no workspace, which are answered as they were before there were workspaces).
 */

/** What was understood, and the words as they were said: "open citrix workspace" may be about an app, and is then left to what would have taken those words without this command. */
type Slots = ParsedWorkspace & { said: string };

const SELF = 'workspace';

/**
 * What the words come to when no workspace is what they are about: "open citrix workspace" is about an app, and "start my slack workspace" may be. They go where they would have gone if there were no
 * command for workspaces (every other command is asked, as the engine does), and what came of that is said first. When nothing was done for them, what the workspaces have to say of the words follows it,
 * so that someone who has workspaces and mistyped a name is shown the names, and someone who does not is told where they are turned on. Words that no other command takes are answered by `ours` alone.
 */
async function otherwise(
  said: string,
  ctx: RunContext,
  ours: CommandResult,
): Promise<CommandResult> {
  const others = ctx.services.listCommands().filter(({ id }) => id !== SELF);
  const intent = createCommandEngine({ modules: others }).parse(said, {
    now: ctx.now,
    turns: ctx.turns,
  });
  if (intent === null) return ours;
  const result = await runIntent(intent, ctx);
  return result.failed === true ? { ...result, cards: [...result.cards, ...ours.cards] } : result;
}

/** The name as it was written, with its capitals: the words are read in lower case, and a workspace that is kept by a name is called what the person called it. */
function writtenAs(raw: string, name: string): string {
  const folded = raw.normalize('NFKC');
  const at = folded.toLowerCase().lastIndexOf(name);
  if (at < 0) return name;
  const written = folded.slice(at, at + name.length);
  // A letter whose lower case is longer than itself (a capital I with a dot) puts the places of the two texts out of step: what was cut then is not the name, and the name is kept as it was read.
  return written.toLowerCase() === name ? written : name;
}

/** The workspace that a name is: as it was said, and, for a name that was kept as "my reading list" and said as "start my reading list workspace", with the word that the words around it took away. */
function lookup(workspaces: Workspaces, name: string): Workspace | null {
  return workspaces.find(name) ?? workspaces.find(`my ${name}`) ?? workspaces.find(`the ${name}`);
}

/** What starting a workspace asks of the PC, as the services of this command give it. */
function openPortsOf(ctx: RunContext, files: FileToolsService): OpenPorts {
  const { system, ui } = ctx.services;
  return {
    findApps: (query, limit) => system.findApps(query, limit),
    launchApp: (app, signal, lastLook) => system.launchApp(app, signal, lastLook),
    openFile: async (path, signal, beforeHandoff) => {
      const attempt = await files.open(path, signal, beforeHandoff);
      return attempt.ok
        ? { ok: true, value: attempt.value }
        : { ok: false, reason: attempt.reason };
    },
    openUrl: (url) => ui.openExternal(url),
  };
}

const ASK_ON_SCREEN = 'Please confirm on the screen.';

function list(ctx: RunContext, workspaces: Workspaces): CommandResult {
  if (workspaces.unavailable() === 'off') return { cards: [refusalCard(ctx, 'off')] };
  if (!workspaces.ready()) return { cards: [lockedCard(ctx)], failed: true };
  const all = workspaces.list();
  return {
    cards: listCards(ctx, all),
    speech:
      all.length === 0
        ? 'You have no workspaces yet.'
        : all.length === 1
          ? 'You have one workspace. It is on the screen.'
          : `You have ${String(all.length)} workspaces. They are on the screen.`,
  };
}

function show(ctx: RunContext, workspaces: Workspaces, name: string): CommandResult {
  if (workspaces.unavailable() === 'off') return { cards: [refusalCard(ctx, 'off')] };
  if (!workspaces.ready()) return { cards: [lockedCard(ctx)], failed: true };
  const found = lookup(workspaces, name);
  if (found === null) return unknown(ctx, workspaces, name);
  return { cards: showCards(ctx, found), speech: 'It is on the screen.' };
}

function unknown(ctx: RunContext, workspaces: Workspaces, name: string): CommandResult {
  return {
    cards: [unknownCard(ctx, name, workspaces.list())],
    speech: 'I do not have a workspace by that name.',
  };
}

function start(
  ctx: RunContext,
  workspaces: Workspaces,
  ports: OpenPorts,
  slots: Extract<Slots, { action: 'start' }>,
): CommandResult | Promise<CommandResult> {
  const refused = workspaces.unavailable();
  if (refused === 'read-only') return { cards: [refusalCard(ctx, refused)] };
  // With the switch off, or when no workspace is called so, the words may be about an app ("open citrix workspace").
  if (refused === 'off') return otherwise(slots.said, ctx, { cards: [refusalCard(ctx, 'off')] });
  if (!workspaces.ready()) return { cards: [lockedCard(ctx)], failed: true };
  const found = lookup(workspaces, slots.name);
  if (found === null) return otherwise(slots.said, ctx, unknown(ctx, workspaces, slots.name));

  // What a yes is given to: the workspace as it is shown now, in the stretch of time that it is shown in.
  const asked: AskedAbout = { workspace: found, session: workspaces.session() };
  let outcome: StartOutcome | undefined;
  const words = startWords(found);
  const question = ctx.services.confirm.request({
    action: 'workspace',
    title: words.title,
    detail: words.detail,
    confirmLabel: 'Start it',
    danger: false,
    run: async (signal) => {
      outcome = await workspaces.start(found.id, ports, signal, asked);
    },
    outcome: () => {
      if (outcome === undefined) return undefined;
      return outcome.ok ? startedCard(ctx, outcome) : startFailureCard(ctx, outcome.reason);
    },
  });
  return {
    cards: [...previewCards(ctx, found), question],
    speech: `${words.title} ${ASK_ON_SCREEN}`,
    pin: true,
  };
}

/** The refusals of a capture, which are not a failure of the PC: the person is told what to switch on, or to wait. */
const CAPTURE_REFUSALS = new Set<string>(['off', 'read-only', 'windows-off', 'private']);

/** What a capture came to, as a card. */
function capturedCard(ctx: RunContext, result: CaptureOutcome, name: string): Card {
  return result.ok
    ? savedCard(ctx, result.workspace, result.replaced, result.left)
    : captureFailureCard(ctx, result.reason, name);
}

async function capture(
  ctx: RunContext,
  workspaces: Workspaces,
  ports: OpenPorts,
  name: string,
): Promise<CommandResult> {
  const refused = workspaces.unavailable();
  if (refused !== null) return { cards: [refusalCard(ctx, refused)] };
  if (!workspaces.ready()) return { cards: [lockedCard(ctx)], failed: true };
  const existing = workspaces.find(name);

  if (existing !== null) {
    // A name that is kept is replaced only by a yes to the question that says so, and not when the switch or the mode went off and on since it was asked.
    const session = workspaces.session();
    let outcome: Card | undefined;
    const words = replaceWords(existing);
    const question = ctx.services.confirm.request({
      action: 'workspace',
      title: words.title,
      detail: words.detail,
      confirmLabel: 'Replace it',
      danger: false,
      run: async (signal) => {
        if (workspaces.session() !== session) {
          outcome = replaceChangedCard(ctx);
          return;
        }
        // The workspace keeps the name that it has: it is replaced, and not renamed by the capitals of the words that asked for it.
        outcome = capturedCard(
          ctx,
          await workspaces.capture(existing.name, ports, signal, { replace: true }),
          existing.name,
        );
      },
      outcome: () => outcome,
    });
    return { cards: [question], speech: `${words.title} ${ASK_ON_SCREEN}`, pin: true };
  }

  const result = await workspaces.capture(name, ports, ctx.signal);
  const card = capturedCard(ctx, result, name);
  if (result.ok) return { cards: [card], speech: 'Saved.', autoCloseMs: 4000 };
  return { cards: [card], ...(CAPTURE_REFUSALS.has(result.reason) ? {} : { failed: true }) };
}

function remove(ctx: RunContext, workspaces: Workspaces, name: string): CommandResult {
  // What the person asked to be forgotten can be, whatever the switch says: it is their own list.
  if (!workspaces.ready()) return { cards: [lockedCard(ctx)], failed: true };
  const found = lookup(workspaces, name);
  if (found === null) return unknown(ctx, workspaces, name);
  let outcome: Card | undefined;
  const words = deleteWords(found);
  const question = ctx.services.confirm.request({
    action: 'workspace-delete',
    title: words.title,
    detail: words.detail,
    confirmLabel: 'Delete it',
    danger: false,
    run: async () => {
      const removed = workspaces.remove(found.id);
      if (!removed.ok) {
        outcome =
          removed.reason === 'locked' ? lockedCard(ctx) : unknownCard(ctx, name, workspaces.list());
        return;
      }
      outcome = deletedCard(ctx, removed.workspace, await workspaces.flush());
    },
    outcome: () => outcome,
  });
  return { cards: [question], speech: `${words.title} ${ASK_ON_SCREEN}`, pin: true };
}

export const workspaceCommand = defineCommand<Slots>({
  id: SELF,
  number: 64,
  group: 'productivity',
  title: 'Workspaces',
  icon: 'app',
  examples: [
    'Start my writing workspace',
    'Save my windows as writing',
    'List my workspaces',
    "What's in my writing workspace",
    'Delete the writing workspace',
  ],

  match(input) {
    const parsed = parseWorkspace(input.text);
    if (parsed === null) return null;
    return {
      slots:
        parsed.action === 'capture'
          ? { ...parsed, name: writtenAs(input.raw, parsed.name), said: input.raw }
          : { ...parsed, said: input.raw },
      score: 0.97,
    };
  },

  async run(slots, ctx): Promise<CommandResult> {
    const tools = ctx.services.tools;
    const workspaces = tools?.workspaces;
    if (tools === undefined || workspaces === undefined) {
      const off = { cards: [refusalCard(ctx, 'off')] };
      return slots.action === 'start' ? otherwise(slots.said, ctx, off) : off;
    }
    switch (slots.action) {
      case 'list':
        return list(ctx, workspaces);
      case 'show':
        return show(ctx, workspaces, slots.name);
      case 'start':
        return start(ctx, workspaces, openPortsOf(ctx, tools.files), slots);
      case 'capture':
        return capture(ctx, workspaces, openPortsOf(ctx, tools.files), slots.name);
      case 'delete':
        return remove(ctx, workspaces, slots.name);
    }
  },
});
