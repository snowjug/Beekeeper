import { describe, expect, it } from 'vitest';
import { asks, says } from './support/world';
import { queenWorld } from './support/queen';

// AI-05: how the user's choice of "Thinking" reaches the models that a task asks. The Queen, her planner, the manager and the bees are the real ones; the model is a script that records how it
// was asked (the kind of model that was wanted), the PC a fake and the user a function.

const QUICK = { needs: ['tools'], mode: 'fast' };
const CAREFUL = { needs: ['tools'], mode: 'deliberate' };

const SHORT = 'What is the weather in Paris?';
const SEVERAL = 'Find the weather in Paris, then set an alarm for 7:30.';
/** A call that cannot be run: the planner counts it as a step that went badly. */
const badCall = () => asks('get_weather', { nonsense: true }, 'bad');
const withMode = (agentMode: string) => ({ ai: { agentMode } });

describe('the models that a task asks first', () => {
  it('are the careful ones, as it always was, when the user chose nothing', async () => {
    const w = queenWorld({ turns: [badCall(), says('I could not.')] });

    const view = await w.say(SHORT);

    expect(view.state).toBe('succeeded');
    expect(w.optionsSeen).toEqual([CAREFUL, CAREFUL]);
  });

  it('are the quick ones for the whole task when the user chose quick, whatever goes wrong', async () => {
    const w = queenWorld({
      settings: withMode('fast'),
      turns: [badCall(), says('I could not.')],
    });

    await w.say(SEVERAL);

    expect(w.optionsSeen).toEqual([QUICK, QUICK]);
  });

  it('are the quick ones for a short request when the user chose automatic, and the careful ones again once a step goes badly', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      turns: [badCall(), says('I could not.')],
    });

    await w.say(SHORT);

    expect(w.optionsSeen).toEqual([QUICK, CAREFUL]);
  });

  it('are the careful ones again at once when the user answers No to a step, with automatic: a No is a step that went badly, as the settings say', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      autoAnswer: 'declined',
      turns: [
        asks('empty_recycle_bin', {}, 'ask'),
        says('You did not want the Recycle Bin emptied, so I left it.'),
      ],
    });

    const view = await w.say('Empty the Recycle Bin.');

    expect(view.steps.map((step) => step.state)).toEqual(['declined']);
    expect(w.approvals.asked).toHaveLength(1);
    // The step was asked of the quick models, and what the task says after the No is thought through by the careful ones.
    expect(w.optionsSeen).toEqual([QUICK, CAREFUL]);
  });

  it('stay the quick ones, with automatic, when the user answers Yes to the same step', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      autoAnswer: 'approved',
      turns: [asks('empty_recycle_bin', {}, 'ask'), says('The Recycle Bin is empty.')],
    });

    const view = await w.say('Empty the Recycle Bin.');

    expect(view.steps.map((step) => step.state)).toEqual(['done']);
    expect(w.optionsSeen).toEqual([QUICK, QUICK]);
  });

  it('stay the quick ones, with automatic, for a short request that goes well', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      turns: [asks('get_weather', { place: 'Paris' }), says('Paris is 18 degrees.')],
    });

    const view = await w.say(SHORT);

    expect(view.state).toBe('succeeded');
    expect(w.optionsSeen).toEqual([QUICK, QUICK]);
  });

  it('are the careful ones from the first step, with automatic, for a request with several steps', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      turns: [badCall(), says('I could not.')],
    });

    await w.say(SEVERAL);

    expect(w.optionsSeen).toEqual([CAREFUL, CAREFUL]);
  });

  it('are chosen when a task begins, so that a change in the settings is for the next task', async () => {
    const w = queenWorld({ turns: [says('One.'), says('Two.')] });

    await w.say(SHORT);
    w.settings.ai.agentMode = 'fast';
    await w.say(SHORT);

    expect(w.optionsSeen).toEqual([CAREFUL, QUICK]);
  });
});

describe('the models that a bee asks', () => {
  const handOver = asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.' });

  it('are the quick ones of its role, and a bee that goes badly turns to the careful ones with automatic, without the Queen', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      turns: [handOver, badCall(), says('Nothing found.'), says('The scout found nothing.')],
    });

    const view = await w.say(SHORT);

    expect(view.state).toBe('succeeded');
    // The Queen, the bee, the bee again after its step went badly, and the Queen: her task went well, so she stays with the quick ones.
    expect(w.optionsSeen).toEqual([QUICK, QUICK, CAREFUL, QUICK]);
  });

  it('are the quick ones whatever the Queen asks for a part, when the user chose quick', async () => {
    const w = queenWorld({
      settings: withMode('fast'),
      turns: [
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.', mode: 'deliberate' }),
        says('Paris is 18 degrees.'),
        says('It is 18 degrees in Paris.'),
      ],
    });

    await w.say(SEVERAL);

    expect(w.optionsSeen).toEqual([QUICK, QUICK, QUICK]);
  });

  it('are the careful ones for a part that the Queen asks for as one, with automatic, while she goes on with the quick ones', async () => {
    const w = queenWorld({
      settings: withMode('auto'),
      turns: [
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.', mode: 'deliberate' }),
        says('Paris is 18 degrees.'),
        says('It is 18 degrees in Paris.'),
      ],
    });

    await w.say(SHORT);

    expect(w.optionsSeen).toEqual([QUICK, CAREFUL, QUICK]);
  });
});
