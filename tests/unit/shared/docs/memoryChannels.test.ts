import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEMORY_EVENTS, MEMORY_INVOKE } from '@shared/ipc/areas/memory.channels';

/** A document as one line of text, so that where its lines break does not matter to what it says. */
const read = (name: string): string =>
  readFileSync(join(process.cwd(), name), 'utf8').replace(/\s+/g, ' ');

// c-wire 080029 F1: `memory:edit` was wired to the page of the settings and SECURITY.md went on saying that the page had four channels and that only the bar and the
// buttons of its cards write to the memory, so that neither the security review nor the checklist of Windows saw the edit. What the page may do to the memory is what
// SECURITY.md says that it may: every channel of the memory is named in it.
describe('SECURITY.md and the channels of the memory', () => {
  const security = read('SECURITY.md');

  it.each(Object.keys({ ...MEMORY_INVOKE, ...MEMORY_EVENTS }))('names %s', (channel) => {
    expect(security).toContain(`\`${channel}\``);
  });

  it('says that what the page of the settings asks for is not held by read-only mode or by a stop, and that the assistant has no edit', () => {
    expect(security).toContain(
      'none of them is held by read-only mode, by the switch or by a stop',
    );
    expect(security).toContain('the assistant has no edit at all');
  });
});
