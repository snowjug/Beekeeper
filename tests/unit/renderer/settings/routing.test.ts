import { describe, expect, it } from 'vitest';
import type { LlmProvider } from '@shared/ai/settings';
import { emptyUsage, type UsageCounts, type UsageSummary } from '@shared/ai/usage';
import {
  describeUsage,
  favouriteOptions,
  favouriteValue,
  formatLimit,
  formatMonth,
  formatUsd,
  hasModelOnThisPc,
  hasModels,
  limitNote,
  parseLimit,
  unpricedCloudModels,
  usageRows,
} from '@renderer/settings/lib/routing';

const PRICE = { inputPerMillion: 0.15, outputPerMillion: 0.6 };

function provider(overrides: Partial<LlmProvider> & Pick<LlmProvider, 'id'>): LlmProvider {
  return {
    label: overrides.id,
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.2',
    tier: 'fast',
    tools: true,
    vision: false,
    price: null,
    enabled: true,
    ...overrides,
  };
}

const LOCAL = provider({ id: 'ollama', label: 'Ollama' });
const CLOUD = provider({
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  price: PRICE,
});

const NONE = { useAzureOpenAi: false, azurePrice: null, llmProviders: [] as LlmProvider[] };

const counts = (overrides: Partial<UsageCounts> = {}): UsageCounts => ({
  ...emptyUsage(),
  ...overrides,
});

describe('the favourites to choose from', () => {
  it('are only "Choose for me" when no model is set up', () => {
    expect(favouriteOptions(NONE, '')).toEqual([{ value: '', label: 'Choose for me' }]);
  });

  it('list Azure when it is on, then every added model in its order, marking those that are off', () => {
    const options = favouriteOptions(
      {
        ...NONE,
        useAzureOpenAi: true,
        llmProviders: [LOCAL, provider({ ...CLOUD, enabled: false })],
      },
      '',
    );
    expect(options).toEqual([
      { value: '', label: 'Choose for me' },
      { value: 'azure', label: 'Azure OpenAI' },
      { value: 'ollama', label: 'Ollama' },
      { value: 'openai', label: 'OpenAI (switched off)' },
    ]);
  });

  it('keep Azure while it is the pick even if it was switched off, and drop it otherwise', () => {
    expect(favouriteOptions(NONE, 'azure').map((option) => option.label)).toEqual([
      'Choose for me',
      'Azure OpenAI (switched off)',
    ]);
    expect(favouriteOptions(NONE, 'ollama').map((option) => option.value)).toEqual(['']);
  });

  it('show a pick that names nothing as "Choose for me", and any other pick as it is', () => {
    const options = favouriteOptions({ ...NONE, llmProviders: [LOCAL] }, '');
    expect(favouriteValue(options, 'ollama')).toBe('ollama');
    expect(favouriteValue(options, 'gone-model')).toBe('');
    expect(favouriteValue(options, '')).toBe('');
  });
});

describe('what there is to choose between', () => {
  it('knows a model on this PC only when it is switched on', () => {
    expect(hasModelOnThisPc({ llmProviders: [LOCAL] })).toBe(true);
    expect(hasModelOnThisPc({ llmProviders: [provider({ ...LOCAL, enabled: false })] })).toBe(
      false,
    );
    expect(hasModelOnThisPc({ llmProviders: [CLOUD] })).toBe(false);
    expect(hasModelOnThisPc({ llmProviders: [] })).toBe(false);
  });

  it('has models when Azure is on or one was added, even a switched-off one', () => {
    expect(hasModels(NONE)).toBe(false);
    expect(hasModels({ ...NONE, useAzureOpenAi: true })).toBe(true);
    expect(hasModels({ ...NONE, llmProviders: [provider({ ...LOCAL, enabled: false })] })).toBe(
      true,
    );
  });

  it('finds the cloud models a limit could not count: on, in the cloud and without a price', () => {
    const unpriced = provider({ ...CLOUD, id: 'other', label: 'Other', price: null });
    expect(
      unpricedCloudModels({
        useAzureOpenAi: true,
        azurePrice: null,
        llmProviders: [
          LOCAL,
          CLOUD,
          unpriced,
          provider({ ...unpriced, id: 'off', enabled: false }),
        ],
      }),
    ).toEqual(['Azure OpenAI', 'Other']);
    expect(unpricedCloudModels({ ...NONE, useAzureOpenAi: true, azurePrice: PRICE })).toEqual([]);
    expect(unpricedCloudModels({ ...NONE, azurePrice: null })).toEqual([]);
  });
});

describe('the monthly limit as typed', () => {
  it('is an amount in dollars, with or without a dollar sign and cents', () => {
    expect(parseLimit('5')).toEqual({ ok: true, limit: 5 });
    expect(parseLimit(' $12.50 ')).toEqual({ ok: true, limit: 12.5 });
    expect(parseLimit('0')).toEqual({ ok: true, limit: 0 });
    expect(parseLimit('100000')).toEqual({ ok: true, limit: 100_000 });
  });

  it('is "no limit" when it is empty', () => {
    expect(parseLimit('')).toEqual({ ok: true, limit: null });
    expect(parseLimit('   ')).toEqual({ ok: true, limit: null });
  });

  it('is refused, with the way to write it, when it is anything else', () => {
    for (const text of ['-5', '1e3', '12.345', '1,000', 'five', '$', '5 dollars', '100000.01']) {
      const parsed = parseLimit(text);
      expect(parsed.ok, text).toBe(false);
      if (!parsed.ok) expect(parsed.message, text).toMatch(/US dollars/);
    }
  });

  it('is written back the way it can be typed again', () => {
    expect(formatLimit(null)).toBe('');
    expect(formatLimit(5)).toBe('5');
    expect(formatLimit(0)).toBe('0');
    expect(formatLimit(12.5)).toBe('12.50');
    for (const limit of [0, 5, 12.5, 0.25, 99999.99]) {
      expect(parseLimit(formatLimit(limit))).toEqual({ ok: true, limit });
    }
  });
});

describe('money and months in words', () => {
  it('shows cents, and more digits only for amounts below one cent', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(12.349)).toBe('$12.35');
    expect(formatUsd(0.5)).toBe('$0.50');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(0.00001)).toBe('less than $0.0001');
  });

  it('names the month, and leaves what it does not understand as it is', () => {
    expect(formatMonth('2026-12')).toBe('December 2026');
    expect(formatMonth('2027-01')).toBe('January 2027');
    expect(formatMonth('soon')).toBe('soon');
  });
});

describe('what a model used', () => {
  const used = counts({ requests: 3, inputTokens: 12_345, outputTokens: 678, costUsd: 0.0042 });

  it('says the cost is nothing on this PC and an estimate in the cloud', () => {
    expect(describeUsage(used, 'this-pc')).toBe(
      '3 requests, 12,345 tokens in, 678 tokens out; free, on this PC.',
    );
    expect(describeUsage(used, 'cloud')).toBe(
      '3 requests, 12,345 tokens in, 678 tokens out; about $0.0042.',
    );
    expect(describeUsage(counts({ requests: 1 }), 'cloud')).toMatch(/^1 request, /);
  });

  it('says what could not be estimated because no price was entered', () => {
    const unpriced = counts({
      requests: 2,
      inputTokens: 100,
      outputTokens: 50,
      unpricedRequests: 2,
    });
    expect(describeUsage(unpriced, 'cloud')).toBe(
      '2 requests, 100 tokens in, 50 tokens out; no price entered, so no estimate.',
    );
    const some = counts({ ...used, unpricedRequests: 1 });
    expect(describeUsage(some, 'cloud')).toBe(
      '3 requests, 12,345 tokens in, 678 tokens out; about $0.0042, not counting 1 request with no price.',
    );
  });

  it('lists each model by the name it has in Settings, Azure by its own, a removed one by its id', () => {
    const summary: UsageSummary = {
      month: '2026-12',
      total: counts({ requests: 6 }),
      byProvider: [
        { id: 'openai', counts: counts({ requests: 3, costUsd: 0.2 }) },
        { id: 'azure', counts: counts({ requests: 2, costUsd: 0.1 }) },
        { id: 'ollama', counts: counts({ requests: 1 }) },
        { id: 'old-one', counts: counts({ requests: 1 }) },
      ],
      limitUsd: null,
      remainingUsd: null,
      stored: true,
    };
    const rows = usageRows(summary, { llmProviders: [LOCAL, CLOUD] });
    expect(rows.map(({ id, label, place }) => ({ id, label, place }))).toEqual([
      { id: 'openai', label: 'OpenAI', place: 'cloud' },
      { id: 'azure', label: 'Azure OpenAI', place: 'cloud' },
      { id: 'ollama', label: 'Ollama', place: 'this-pc' },
      { id: 'old-one', label: 'old-one (removed)', place: 'gone' },
    ]);
    expect(rows[2]?.text).toMatch(/free, on this PC/);
    expect(rows[0]?.text).toMatch(/about \$0\.20/);
  });
});

describe('the month next to the limit', () => {
  it('says nothing when there is no limit', () => {
    expect(limitNote(null, 0)).toBeNull();
    expect(limitNote(null, 42)).toBeNull();
  });

  it('says how much is left, and warns once nothing is, also for a limit of zero', () => {
    expect(limitNote(10, 2.5)).toEqual({ tone: 'info', text: '$7.50 left of $10.00 this month.' });
    for (const [limit, spent] of [
      [10, 10],
      [10, 12.5],
      [0, 0],
    ] as const) {
      const reached = limitNote(limit, spent);
      expect(reached?.tone, `${limit} ${spent}`).toBe('warning');
      expect(reached?.text, `${limit} ${spent}`).toMatch(/Models on this PC still answer/);
    }
  });
});
