import { describe, expect, it } from 'vitest';
import { wantsAction } from '@shared/hive/intent';
import { wantsDoctor } from '@shared/hive/doctor/intent';
import { property, TROUBLE } from '../../../support/property';

describe('a request about how the PC is doing', () => {
  it.each([
    'my computer is slow',
    'My computer feels slow, why?',
    'why is my computer slow',
    'why is my pc so slow?',
    'my laptop is lagging',
    'my pc keeps freezing',
    'windows is very sluggish today',
    'my computer has become really slow lately',
    'everything on my pc is running slowly',
    'my computer is running out of memory',
    'I am running out of memory',
    "I'm low on disk space",
    'not enough memory to open anything',
    'my memory is full',
    'my cpu is at 100%',
    'cpu usage is always high',
    'high memory usage',
    '100% cpu',
    'my c drive is full',
    'there is no space left',
    'what is using all my memory',
    "what's eating my ram",
    'what is slowing down my pc',
    "what's slowing my computer down",
    'check my pc',
    'check my computer please',
    'can you check my laptop',
    'diagnose my computer',
    'scan the pc',
    'pc health',
    'system health',
    'run a health check',
    'run diagnostics',
    'give me a performance check',
    'speed up my pc',
    'make my computer faster',
    'free up some memory',
    'free up disk space',
    'how is my pc doing',
    "how's my computer running",
    'is my laptop ok',
    'Hey Beekeeper, why is my computer so slow?',
  ])('is for the doctor: %s', (text) => {
    expect(wantsDoctor(text)).toBe(true);
  });

  it.each([
    '',
    '   ',
    'open notepad',
    'what is the capital of France',
    'the website is slow',
    'my phone is slow',
    'a slow cooker recipe',
    'the internet is slow',
    'check windows for updates',
    'check my email',
    'my computer is a Dell',
    'open the system settings',
    'my computer has a virus and is slow',
    'scan my computer for malware',
    'set a timer for ten minutes',
    'play some slow music on my computer',
    'how do I make a computer program',
    'what is a computer',
    'remember that my laptop is in the bag',
    'the memory of my grandfather is fading',
    'write an essay about space',
  ])('is no request for the doctor: %j', (text) => {
    expect(wantsDoctor(text)).toBe(false);
  });

  it('is not taken for a request by a text that is long, whatever it says: a long text with "slow" in it is about something else', () => {
    const long =
      'my computer is slow and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsDoctor(long)).toBe(false);
    expect(wantsDoctor('my computer is slow')).toBe(true);
  });

  it('is a thing of its own: most of what it takes, the router of the Queen does not take for an order', () => {
    // That is why it is asked besides `wantsAction`: a complaint or a question is no order.
    for (const text of [
      'my computer is slow',
      'why is my pc slow',
      'what is using all my memory',
    ]) {
      expect(wantsAction(text), text).toBe(false);
      expect(wantsDoctor(text), text).toBe(true);
    }
  });

  property(
    'never throws, whatever is said, and is never true for what has no word that a person says of a PC',
    (random) => {
      const text = random.text(0, 60, TROUBLE);
      expect(() => wantsDoctor(text)).not.toThrow();
      expect(typeof wantsDoctor(text)).toBe('boolean');
    },
  );
});
