import { describe, expect, it } from 'vitest';
import { parseWorkspace } from '@shared/hive/tools/workspaces/grammar';

const start = (name: string) => ({ action: 'start', name });

describe('the words that start a workspace', () => {
  it.each([
    ['start my writing workspace', 'writing'],
    ['open the writing workspace', 'writing'],
    ['launch my reading list workspace', 'reading list'],
    ['load my writing workspace', 'writing'],
    ['set up my writing workspace', 'writing'],
    ['switch to my writing workspace', 'writing'],
    ['switch to the writing workspace', 'writing'],
    ['start workspace writing', 'writing'],
    ['open workspace writing', 'writing'],
    ['launch the workspace called writing', 'writing'],
    ['open my work & play workspace', 'work & play'],
    ['start my c++ workspace', 'c++'],
    ['start my \u0939\u093f\u0902\u0926\u0940 workspace', '\u0939\u093f\u0902\u0926\u0940'],
    ['open my caf\u00e9 workspace', 'caf\u00e9'],
  ])('"%s"', (words, name) => {
    expect(parseWorkspace(words)).toEqual(start(name));
  });

  it.each([
    'start',
    'start workspace',
    'open workspace',
    'start my day',
    'start a timer for ten minutes',
    'open chrome',
    'open my workspaces folder',
    'start this workspace',
    'open that workspace',
    'start the workspace',
    'start my workspace',
    'close my writing workspace',
    'close the writing workspace',
    'start my a very long name that goes on and on and on and on workspace',
    'open workspace workspace',
  ])('"%s" starts none', (words) => {
    expect(parseWorkspace(words)?.action === 'start').toBe(false);
  });
});

describe('the words that list the workspaces and say what is in one', () => {
  it.each([
    'list my workspaces',
    'show my workspaces',
    'list workspaces',
    'my workspaces',
    'what workspaces do i have',
    'what are my workspaces',
    'which workspaces do i have',
    'show all my workspaces',
  ])('"%s" lists them', (words) => {
    expect(parseWorkspace(words)).toEqual({ action: 'list' });
  });

  it.each([
    ['what is in my writing workspace', 'writing'],
    ["what's in the writing workspace", 'writing'],
    ['show the writing workspace', 'writing'],
    ['show me my writing workspace', 'writing'],
    ['what does my writing workspace open', 'writing'],
    ['what is in workspace writing', 'writing'],
  ])('"%s" says what is in one', (words, name) => {
    expect(parseWorkspace(words)).toEqual({ action: 'show', name });
  });
});

describe('the words that make a workspace of the windows on the screen', () => {
  it.each([
    ['save my windows as writing', 'writing'],
    ['save my windows as writing workspace', 'writing'],
    ['save my windows as the writing workspace', 'writing'],
    ['save my windows as a workspace called writing', 'writing'],
    ['save my open windows as writing', 'writing'],
    ['save these windows as writing', 'writing'],
    ['save my layout as writing', 'writing'],
    ['save my apps as writing', 'writing'],
    ['make a workspace from my windows called writing', 'writing'],
    ['make a workspace out of my windows called writing', 'writing'],
    ['create a workspace called writing from my windows', 'writing'],
    ['save my windows as my reading list', 'my reading list'],
  ])('"%s"', (words, name) => {
    expect(parseWorkspace(words)).toEqual({ action: 'capture', name, replace: false });
  });

  it('replaces the one that is kept when it is said so', () => {
    expect(parseWorkspace('replace my writing workspace with my windows')).toEqual({
      action: 'capture',
      name: 'writing',
      replace: true,
    });
    expect(parseWorkspace('replace the writing workspace with these windows')).toEqual({
      action: 'capture',
      name: 'writing',
      replace: true,
    });
    expect(parseWorkspace('overwrite my writing workspace with my open windows')).toEqual({
      action: 'capture',
      name: 'writing',
      replace: true,
    });
  });

  it.each([
    'save my windows',
    'save my windows as',
    'save my windows as it',
    'save my windows as everything',
    'save my work as writing',
    'save the file as writing',
    'save my windows as a very long name that goes on and on and on and on',
    'replace my writing workspace with a file',
  ])('"%s" saves none', (words) => {
    expect(parseWorkspace(words)).toBeNull();
  });
});

describe('the words that take a workspace away', () => {
  it.each([
    ['delete the writing workspace', 'writing'],
    ['remove my writing workspace', 'writing'],
    ['forget the writing workspace', 'writing'],
    ['delete workspace writing', 'writing'],
    ['get rid of my writing workspace', 'writing'],
  ])('"%s"', (words, name) => {
    expect(parseWorkspace(words)).toEqual({ action: 'delete', name });
  });

  it.each([
    'delete all my workspaces',
    'delete my workspaces',
    'delete the workspace',
    'delete everything',
    'remove my windows',
    'delete the file called workspace',
    'delete the file named workspace',
  ])('"%s" takes none away', (words) => {
    expect(parseWorkspace(words)).toBeNull();
  });
});

describe('what is not about workspaces', () => {
  it.each([
    'what is the weather',
    'open notepad',
    'snap this window left',
    'tile my windows',
    'put my windows back',
    'workspace',
    'work space',
    'space',
    'tell me about workspaces in general',
    'workspaces',
  ])('"%s"', (words) => {
    expect(parseWorkspace(words)).toBeNull();
  });
});
