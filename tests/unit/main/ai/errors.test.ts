import { describe, expect, it } from 'vitest';
import {
  AiError,
  describeFailure,
  failureMessage,
  shouldFailOver,
  type AiErrorKind,
} from '@main/ai/errors';
import { AiError as AzureAiError, describeAiError } from '@main/ai/azureOpenAi';

const ALL_KINDS: readonly AiErrorKind[] = [
  'unconfigured',
  'auth',
  'not-found',
  'rate-limit',
  'content-filter',
  'bad-request',
  'server',
  'network',
  'timeout',
  'aborted',
  'budget',
  'unpriced',
  'no-provider',
  'local-only',
  'memory',
];

describe('what happens next after a failure', () => {
  it('goes on to another provider when the trouble is the provider', () => {
    for (const kind of [
      'unconfigured',
      'auth',
      'not-found',
      'rate-limit',
      'server',
      'network',
      'timeout',
    ] as const) {
      expect(shouldFailOver(kind), kind).toBe(true);
    }
  });

  it('stops when going on would dodge a refusal, break a limit or ignore a cancel', () => {
    for (const kind of [
      'content-filter',
      'bad-request',
      'aborted',
      'budget',
      'unpriced',
      'no-provider',
      'local-only',
      'memory',
    ] as const) {
      expect(shouldFailOver(kind), kind).toBe(false);
    }
  });

  it('decides for every kind', () => {
    const failOver = ALL_KINDS.filter((kind) => shouldFailOver(kind));
    expect(failOver).toHaveLength(7);
  });
});

describe('what the user is told', () => {
  it('names the provider in every sentence that is about one, and is never empty', () => {
    for (const kind of ALL_KINDS) {
      const message = failureMessage(kind, 'Ollama llama3.2');
      expect(message, kind).not.toBe('');
      if (!['aborted', 'budget', 'no-provider', 'local-only', 'memory'].includes(kind)) {
        expect(message, kind).toContain('Ollama llama3.2');
      }
    }
  });

  it('points to the place where each problem is fixed', () => {
    expect(failureMessage('auth', 'X')).toBe(
      'X rejected the API key. Check the key in Settings > AI.',
    );
    expect(failureMessage('budget', 'X')).toMatch(/spending limit/);
    expect(failureMessage('budget', 'X')).toMatch(/Settings > AI/);
    expect(failureMessage('unpriced', 'X')).toBe(
      'X has no price in Settings > AI, so it cannot be counted against the spending limit. Add its price, or switch the limit off.',
    );
    expect(failureMessage('local-only', 'X')).toBe(
      'Questions have to stay on this PC, so no cloud model is used. Turn that off in Settings > AI, or use a model on this PC.',
    );
    expect(failureMessage('no-provider', 'X')).toBe(
      'No language model is set up. Add one in Settings > AI.',
    );
    expect(failureMessage('memory', 'X')).toBe(
      'This task has used your memories, and they may not go to this model now: a model in the cloud has them only when Settings > Memory allows it, and nothing that was forgotten, or switched off, since is used again. Use a model on this PC, allow it there, or ask again.',
    );
  });

  it('says that a model on this PC is not running or still loading, never that the internet is down', () => {
    const network = failureMessage('network', 'Ollama', true);
    expect(network).toContain('Ollama');
    expect(network).toMatch(/running on this PC/);
    expect(network).not.toMatch(/internet/i);
    expect(failureMessage('network', 'OpenAI')).toMatch(/internet connection/);
    expect(failureMessage('timeout', 'Ollama', true)).toMatch(/still be loading/);
    expect(failureMessage('timeout', 'OpenAI')).toBe('OpenAI took too long to respond.');
  });

  it('never carries anything but the provider name that it was given', () => {
    for (const kind of ALL_KINDS) {
      expect(failureMessage(kind, 'Label'), kind).not.toMatch(/sk-|Bearer|api-key/i);
    }
  });
});

describe('what the user is told about a failure', () => {
  it('is the sentence of the error when it is one of ours, since those never carry a key or a body', () => {
    const error = new AiError('rate-limit', failureMessage('rate-limit', 'Ollama llama3.2'), 429);
    expect(describeFailure(error)).toBe(
      'Ollama llama3.2 is rate limiting requests right now. Try again in a moment.',
    );
  });

  it('is a plain "had a problem" for anything else, without a word of what threw', () => {
    for (const thrown of [new TypeError('Cannot read properties of undefined'), 'boom', null, 42]) {
      const message = describeFailure(thrown);
      expect(message).toBe('The language model had a problem answering. Try again in a moment.');
    }
  });
});

describe('the error type shared with the Azure client', () => {
  it('is the same class, so an Azure failure is understood by every provider', () => {
    expect(AzureAiError).toBe(AiError);
    const error = new AzureAiError('rate-limit', 'slow down', 429);
    expect(error).toBeInstanceOf(AiError);
    expect(shouldFailOver(error.kind)).toBe(true);
    expect(error.status).toBe(429);
  });

  it('is described for the new kinds too, without a wrong word about Azure', () => {
    expect(describeAiError(new AiError('budget', 'x'))).toMatch(/spending limit/);
    expect(describeAiError(new AiError('unpriced', 'x'))).toMatch(
      /^Azure OpenAI has no price in Settings > AI/,
    );
    expect(describeAiError(new AiError('local-only', 'x'))).toMatch(/stay on this PC/);
    expect(describeAiError(new AiError('memory', 'x'))).toMatch(/Settings > Memory/);
    expect(describeAiError(new AiError('no-provider', 'x'))).toMatch(/No language model/);
    expect(describeAiError(new AiError('auth', 'x'))).toBe(
      'Azure rejected the API key. Check the key in Settings > AI.',
    );
  });
});
