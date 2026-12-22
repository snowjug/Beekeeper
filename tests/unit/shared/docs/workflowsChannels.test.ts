import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKFLOWS_EVENTS, WORKFLOWS_INVOKE } from '@shared/ipc/areas/workflows.channels';

/** A document as one line of text, so that where its lines break does not matter to what it says. */
const read = (name: string): string =>
  readFileSync(join(process.cwd(), name), 'utf8').replace(/\s+/g, ' ');

// What the pages of the settings and of the bar may do to the workflows is what SECURITY.md says that they may: every channel of the workflows is named in it, with the window that it is for, so that
// a channel that is added (the four that delete, repair and start again were) cannot be one that the security review and the checklist of Windows do not see.
describe('SECURITY.md and the channels of the workflows', () => {
  const security = read('SECURITY.md');

  it.each(Object.keys({ ...WORKFLOWS_INVOKE, ...WORKFLOWS_EVENTS }))('names %s', (channel) => {
    expect(security).toContain(`\`${channel}\``);
  });

  it('says which window each of the channels that change something is for, and that no page can press the window that confirms it', () => {
    expect(security).toContain(
      'the settings window for `workflows:run`, `workflows:delete`, `workflows:clear`, `workflows:repair`, `workflows:startFresh`, `workflows:clearHistory`, `workflows:startFreshHistory` and `workflows:undoRun`, the assistant window for `workflows:saveTask`',
    );
    expect(security).toContain('each of the twenty-three channels is open to one window alone');
    expect(security).toContain('with Cancel as the default');
  });

  it('says that a change that cannot be taken back is bound to the revision of the list that the page showed, and that the store makes it only if that is still its own', () => {
    expect(security).toContain(
      'is asked with the id and the revision of the list that the page showed',
    );
    expect(security).toContain('the store makes the change only if that revision is still its own');
  });

  it('says that the changes of the history are bound to the stamp of the history that the page showed, which is compared again when the user has answered, and that only the history is touched', () => {
    expect(security).toContain('are asked with the stamp of the history that the page showed');
    expect(security).toContain(
      'the stamp is compared with the history again when the user has answered, in the same turn as the change',
    );
    expect(security).toContain('only the history is touched, never a workflow');
  });

  it('says that what a run changed is put back only from what Guardian recorded of that run, only on a yes that is compared again in the same turn, and never in a private session or while a task is under way', () => {
    expect(security).toContain('What a run changed can be put back from the row of its workflow');
    expect(security).toContain('what Guardian recorded of that task');
    expect(security).toContain(
      'puts back only on a yes, after comparing the mode and the store again in the same turn',
    );
    expect(security).toContain('while a task is under way or when one began meanwhile');
    expect(security).toContain('it is refused in a private session');
    expect(security).toContain(
      'A stop, or a private session that begins, ends what is being put back',
    );
    expect(security).toContain('the register begins no change after the one that was stopped');
    expect(security).toContain(
      'for a private session the service ends the series by the signal that it gave the register',
    );
  });
});
