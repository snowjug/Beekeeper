import { describe, expect, it } from 'vitest';
import {
  decideCapture,
  type AppRef,
  type CaptureInput,
  type SkipReason,
} from '@shared/hive/tools/clipboard/capture';
import { CLIPBOARD_LIMITS } from '@shared/hive/tools/clipboard/item';

const SELF = 4242;

const app = (name: string | null, extra: Partial<AppRef> = {}): AppRef => ({
  pid: 100,
  app: name,
  ...extra,
});

/** A copy from Notepad, made while Notepad is in front, that nothing says no to. */
function input(overrides: Partial<CaptureInput> = {}): CaptureInput {
  return {
    text: 'meeting at noon',
    owner: app('notepad'),
    foreground: app('notepad'),
    excluded: false,
    selfPid: SELF,
    rules: [],
    ...overrides,
  };
}

const skipped = (overrides: Partial<CaptureInput>): SkipReason | 'kept' => {
  const decision = decideCapture(input(overrides));
  return decision.keep ? 'kept' : decision.why;
};

describe('decideCapture: what is worth keeping of a copy', () => {
  it('keeps a plain text that was copied in an app that nothing says no to, and says where it came from', () => {
    expect(decideCapture(input())).toEqual({ keep: true, text: 'meeting at noon', app: 'notepad' });
  });

  it('names the app as Windows names a program: lower case, without its folder and ".exe"', () => {
    const decision = decideCapture(
      input({ owner: app('C:\\Program Files\\Notepad++\\Notepad++.EXE') }),
    );
    expect(decision).toEqual({ keep: true, text: 'meeting at noon', app: 'notepad++' });
  });

  it('keeps the text exactly as it was copied, with its line breaks and blanks', () => {
    const text = '  first\r\n\tsecond  \n';
    expect(decideCapture(input({ text }))).toEqual({ keep: true, text, app: 'notepad' });
  });

  it('keeps a copy of exactly the longest text that is kept, and none that is longer', () => {
    expect(skipped({ text: 'x'.repeat(CLIPBOARD_LIMITS.itemChars) })).toBe('kept');
    expect(skipped({ text: 'x'.repeat(CLIPBOARD_LIMITS.itemChars + 1) })).toBe('too-long');
  });

  const SKIPS: ReadonlyArray<readonly [string, Partial<CaptureInput>, SkipReason]> = [
    [
      'an app that says "do not record this" in a format of the clipboard',
      { excluded: true },
      'excluded',
    ],
    ['no text at all (a picture, a file)', { text: null }, 'not-text'],
    ['an empty text', { text: '' }, 'blank'],
    ['a text of blanks and line breaks', { text: ' \n\t\r\n ' }, 'blank'],
    ['a text of characters that cannot be seen', { text: '\u200b\u200d\u202e' }, 'blank'],
    ['a key that looks like a secret', { text: `sk-${'abcdefgh'.repeat(3)}` }, 'secret'],
    ['a password with its name', { text: 'password: hunter2hunter2' }, 'secret'],
    ['a secret inside a longer text', { text: 'notes\napi_key=abcdef123456\nmore' }, 'secret'],
    ['an owner that is not known', { owner: null }, 'unknown-source'],
    ['an owner whose program cannot be told', { owner: app(null) }, 'unknown-source'],
    ['a copy that Beekeeper made itself', { owner: { pid: SELF, app: 'beekeeper' } }, 'own'],
  ];

  it.each(SKIPS)('does not keep %s', (_name, change, why) => {
    expect(skipped(change)).toBe(why);
  });

  describe('a number of a payment card', () => {
    it.each([
      ['written solid', '4111111111111111'],
      ['in four groups apart by spaces', '4111 1111 1111 1111'],
      ['in four groups apart by dashes', '4111-1111-1111-1111'],
      ['in four groups apart by both', '4111 1111-1111 1111'],
      ['of Amex, in groups of 4, 6 and 5', '3782 822463 10005'],
      ['of 19 digits', '6200000000000000000'],
      ['of 13 digits', '4222222222222'],
      ['inside a sentence', 'Pay with 4111 1111 1111 1111 before Friday, thanks.'],
      ['on a line of its own among others', 'name: Ada\n5500-0000-0000-0004\nexp: 12/29'],
      [
        'written solid, after another number that is not one',
        'ref 1234567890123 then 4111111111111111',
      ],
      [
        'in groups, after another number that is not one',
        'ref 1234 5678 9012 3456 and 4111 1111 1111 1111',
      ],
      ['written in full-width digits', '４１１１１１１１１１１１１１１１'],
      ['with characters inside its groups that cannot be seen', '41\u200b11 1111 11\u200d11 1111'],
      ['in four cells that a tab apart', '4111\t1111\t1111\t1111'],
      ['in groups wrapped across two lines', '4111 1111\n1111 1111'],
      ['in four lines of their own', '4111\n1111\n1111\n1111'],
      ['in groups apart by several spaces', '4111  1111  1111  1111'],
      ['in groups apart by non-breaking spaces', '4111\u00a01111\u00a01111\u00a01111'],
      ['in groups apart by non-breaking hyphens', '4111\u20111111\u20111111\u20111111'],
      ['in groups apart by en dashes', '4111\u20131111\u20131111\u20131111'],
      ['in groups apart by a dash with a space on each side', '4111 - 1111 - 1111 - 1111'],
      ['of Amex, in cells that a tab apart', '3782\t822463\t10005'],
    ])('is not kept when it is %s', (_name, text) => {
      expect(skipped({ text })).toBe('secret');
    });

    it.each([
      ['hyphen', '\u2010'],
      ['non-breaking hyphen', '\u2011'],
      ['figure dash', '\u2012'],
      ['en dash', '\u2013'],
      ['em dash', '\u2014'],
      ['horizontal bar', '\u2015'],
      ['minus sign', '\u2212'],
      ['small em dash', '\ufe58'],
      ['small hyphen-minus', '\ufe63'],
      ['full-width hyphen-minus', '\uff0d'],
    ])(
      'is not kept when its groups are apart by a %s, whether it has blanks around it or not',
      (_name, dash) => {
        expect(skipped({ text: `4111${dash}1111${dash}1111${dash}1111` })).toBe('secret');
        expect(skipped({ text: `4111 ${dash} 1111 ${dash} 1111 ${dash} 1111` })).toBe('secret');
      },
    );

    it.each([
      ['a number that fails the check that card numbers pass', '4111 1111 1111 1112'],
      ['the same, in cells that a tab apart', '4111\t1111\t1111\t1112'],
      ['a number of 20 digits that passes the check', '41110000000000000008'],
      ['a number of 20 digits that begins with a card number', '41110000000000000011'],
      ['a number of 20 digits that ends in a card number', '12344111111111111111'],
      ['a number of 20 digits that ends in a card number of 19 digits', '14111000000000000001'],
      ['a number of 12 digits that passes the check', '411100000008'],
      ['a phone number', '+1 415 555 0132'],
      ['two dates', '2026-12-21 2026-12-22'],
      ['a range of dates', '2026-12-21 - 2026-12-22'],
      ['an amount', 'Total: 1,234,567.89'],
      ['a table of small numbers', '12\t34\t56\t78\n90\t12\t34\t56'],
      ['a card number with a letter inside', '4111 1111 a111 1111'],
    ])('is not mistaken for %s', (_name, text) => {
      expect(skipped({ text })).toBe('kept');
    });
  });

  describe('the apps that are never touched, whatever copied the text', () => {
    it.each(['keepass', 'KeePassXC.exe', '1Password', 'bitwarden', 'lastpass', 'nordpass'])(
      'a copy from the password manager %s is not kept',
      (name) => {
        expect(skipped({ owner: app(name) })).toBe('off-limits');
        expect(skipped({ foreground: app(name) })).toBe('off-limits');
      },
    );

    it.each(['cmd', 'powershell', 'pwsh', 'windowsterminal', 'regedit', 'taskmgr'])(
      'a copy from %s is not kept',
      (name) => {
        expect(skipped({ owner: app(name) })).toBe('off-limits');
      },
    );

    it('is held to the owner of the copy and to the window that is in front, either of them', () => {
      expect(skipped({ owner: app('notepad'), foreground: app('keepass') })).toBe('off-limits');
      expect(skipped({ owner: app('keepass'), foreground: app('notepad') })).toBe('off-limits');
    });

    it('holds a copy that has no window in front to its owner alone', () => {
      expect(skipped({ foreground: null })).toBe('kept');
      expect(skipped({ foreground: null, owner: app('keepass') })).toBe('off-limits');
    });

    it('does not know a copy that was made while a window of a program that cannot be told is in front', () => {
      expect(skipped({ foreground: app(null) })).toBe('unknown-source');
    });

    it('is held to the rules of the user: never, and ask too, since nobody can be asked about a copy', () => {
      const rules = [
        { app: 'secretapp', access: 'never' as const },
        { app: 'askapp', access: 'ask' as const },
        { app: 'friendlyapp', access: 'allow' as const },
      ];
      expect(skipped({ rules, owner: app('secretapp') })).toBe('off-limits');
      expect(skipped({ rules, owner: app('askapp.exe') })).toBe('off-limits');
      expect(skipped({ rules, foreground: app('SecretApp') })).toBe('off-limits');
      expect(skipped({ rules, owner: app('friendlyapp') })).toBe('kept');
      expect(skipped({ rules, owner: app('otherapp') })).toBe('kept');
    });

    it('is held to a rule that names a word of the title of the window in front', () => {
      const rules = [{ app: 'chrome', title: 'bank', access: 'never' as const }];
      expect(
        skipped({
          rules,
          owner: app('chrome'),
          foreground: app('chrome', { title: 'My Bank - Chrome' }),
        }),
      ).toBe('off-limits');
      expect(
        skipped({
          rules,
          owner: app('chrome'),
          foreground: app('chrome', { title: 'Recipes - Chrome' }),
        }),
      ).toBe('kept');
      // A title that was cut may have the word in what was left off: a rule that says never then holds.
      expect(
        skipped({
          rules,
          owner: app('chrome'),
          foreground: app('chrome', { title: 'Very long caption', titleCut: true }),
        }),
      ).toBe('off-limits');
    });

    it('holds an owner that is another process than the window in front to a rule that names a caption, as the strictest reading', () => {
      const rules = [{ app: 'chrome', title: 'bank', access: 'never' as const }];
      expect(
        skipped({
          rules,
          owner: app('chrome', { pid: 7 }),
          foreground: app('notepad', { title: 'Recipes' }),
        }),
      ).toBe('off-limits');
    });

    it('is held to the rules when the program is told in another way of writing it', () => {
      const rules = [{ app: 'Secret App.exe', access: 'never' as const }];
      expect(skipped({ rules, owner: app('C:\\Apps\\SECRET APP.EXE') })).toBe('off-limits');
    });
  });

  describe('what is decided first', () => {
    it('does not read a text that a format says not to record: it says "excluded" whatever the text is', () => {
      expect(skipped({ excluded: true, text: null })).toBe('excluded');
      expect(skipped({ excluded: true, text: 'password: hunter2hunter2' })).toBe('excluded');
    });

    it('does not know the source of a copy that has no owner, so it does not look at the text', () => {
      expect(skipped({ owner: null, text: 'fine text' })).toBe('unknown-source');
      expect(skipped({ owner: null, text: null })).toBe('unknown-source');
    });

    it('lets a copy of Beekeeper itself go before the rules of apps', () => {
      expect(skipped({ owner: { pid: SELF, app: 'keepass' } })).toBe('own');
    });

    it('says that a copy of a secret is a secret before it asks anything about the text any further', () => {
      expect(skipped({ text: 'Bearer abcdefghijklmnopqrstuv' })).toBe('secret');
    });
  });

  it('never keeps a decision that holds anything but the text and the app', () => {
    const decision = decideCapture(input());
    expect(Object.keys(decision).sort()).toEqual(['app', 'keep', 'text']);
    const refusal = decideCapture(input({ excluded: true }));
    expect(Object.keys(refusal).sort()).toEqual(['keep', 'why']);
  });
});
