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
      'the settings window for `workflows:run`, `workflows:delete`, `workflows:clear`, `workflows:repair`, `workflows:startFresh`, `workflows:clearHistory` and `workflows:startFreshHistory`, the assistant window for `workflows:saveTask`',
    );
    expect(security).toContain('each of the eleven channels is open to one window alone');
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
});
