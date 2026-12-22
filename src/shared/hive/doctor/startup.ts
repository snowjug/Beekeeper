/**
 * What the doctor knows of the programs that start with Windows (DO-08): the closed list of the places that it reads, and a closed table of the programs whose start with Windows is a
 * convenience and not a need. The words that are told of a program are written here: the doctor never says what an entry of the PC said of itself, and a program that is not in the
 * table is told as the plain name that it has, or as one that cannot be told, and is never suggested for turning off: a startup entry may be a driver helper, a security product, an
 * OEM tool or something worse, and "unknown" is never "optional". Nothing is suggested by a name that an entry is called by, only by the program that it starts.
 */
import type { StartupSource } from './readings';

/** Where each source is read from, in the words that a person finds in Windows. */
export const SOURCE_NAMES: Readonly<Record<StartupSource, string>> = {
  'run-user': 'your startup list',
  'run-machine': 'the startup list of all accounts',
  'run-machine32': 'the startup list of all accounts for 32-bit programs',
  'folder-user': 'your Startup folder',
  'folder-common': 'the Startup folder of all accounts',
  packaged: 'the startup list of the apps from the Microsoft Store',
};

/**
 * The apps from the Microsoft Store that are a program of the table below, by their whole package family name ("name_publisher", in lower case): only the publisher's own package is that program, since any
 * key of this account can be given the name of one (c-sec 151502 F1).
 */
const PACKAGED_PROGRAMS: ReadonlyMap<string, { label: string; program: string }> = new Map([
  ['spotifyab.spotifymusic_zpdnekdrzrea0', { label: 'Spotify', program: 'spotify' }],
  ['microsoft.skypeapp_kzf8qxf38zg5c', { label: 'Skype', program: 'skype' }],
]);

/** The apps that a person knows by another name than that of their package (the part of the family name before "_", in lower case). Another app is told as the last part of its package name. */
const PACKAGED_LABELS: ReadonlyMap<string, string> = new Map([
  ['microsoftteams', 'Microsoft Teams'],
  ['msteams', 'Microsoft Teams'],
  ['microsoft.windowsterminal', 'Windows Terminal'],
  ['microsoft.yourphone', 'Phone Link'],
  ['microsoft.gamingapp', 'Xbox'],
  ['5319275a.whatsappdesktop', 'WhatsApp'],
  ['91750d7e.slack', 'Slack'],
  ['microsoft.outlookforwindows', 'Outlook'],
  ['microsoft.powerautomatedesktop', 'Power Automate'],
]);

/** What an app from the Microsoft Store is called, from its package family name, and the program of the table that it is, when it is one of those. */
export function packagedApp(family: string): { label: string; program: string | null } {
  const known = PACKAGED_PROGRAMS.get(family.toLowerCase());
  if (known !== undefined) return known;
  const end = family.lastIndexOf('_');
  const name = end < 0 ? family : family.slice(0, end);
  const label = PACKAGED_LABELS.get(name.toLowerCase()) ?? name.slice(name.lastIndexOf('.') + 1);
  return { label, program: null };
}

export interface KnownStartup {
  /** The image name of the program, in lower case and without ".exe": what an entry that starts it is known by. */
  readonly program: string;
  /** What the user knows it as. */
  readonly label: string;
  /** What it is, in a few words. */
  readonly what: string;
  /** What turning off its start with Windows costs: the words for the question and for the result. */
  readonly costs: string;
}

/**
 * The programs whose start with Windows is a convenience: each is a program that the user opens by hand when they want it, and that nothing else needs to be running. Not in it, on purpose:
 * a program that keeps files in step with a service (a sync client stops syncing), the updater of a program that fixes security holes, a driver or a helper of the maker of the PC or of a
 * device, a security product, and every program that starts through a launcher (Discord and the other apps that start through `Update.exe`): those start through a command that this
 * table cannot tell from another, and they are listed and never suggested.
 */
export const KNOWN_STARTUP: readonly KnownStartup[] = [
  {
    program: 'spotify',
    label: 'Spotify',
    what: 'a music player',
    costs: 'Spotify will not open by itself when you sign in: open it when you want music.',
  },
  {
    program: 'steam',
    label: 'Steam',
    what: 'a game store and launcher',
    costs:
      'Steam will not start by itself, so its friends list and its downloads wait until you open it.',
  },
  {
    program: 'epicgameslauncher',
    label: 'Epic Games Launcher',
    what: 'a game store and launcher',
    costs: 'The launcher will not start by itself: open it when you want to play or update a game.',
  },
  {
    program: 'skype',
    label: 'Skype',
    what: 'a calling and chat app',
    costs:
      'Skype will not be signed in when the PC starts, so calls and messages wait until you open it.',
  },
  {
    program: 'zoom',
    label: 'Zoom',
    what: 'a video-call app',
    costs: 'Zoom will not be ready when the PC starts: it opens when you join a meeting.',
  },
  {
    program: 'utorrent',
    label: 'uTorrent',
    what: 'a file-sharing (torrent) app',
    costs: 'Downloads and seeding wait until you open uTorrent yourself.',
  },
  {
    program: 'telegram',
    label: 'Telegram',
    what: 'a chat app',
    costs:
      'Telegram will not be running when the PC starts, so its messages wait until you open it.',
  },
  {
    program: 'viber',
    label: 'Viber',
    what: 'a calling and chat app',
    costs:
      'Viber will not be running when the PC starts, so its calls and messages wait until you open it.',
  },
];

const byProgram = new Map<string, KnownStartup>(
  KNOWN_STARTUP.map((known) => [known.program, known] as const),
);

/** What the table says of the program that an entry starts, whatever the case of its name, or nothing when it is not in it. */
export function knownStartup(program: unknown): KnownStartup | undefined {
  return typeof program === 'string' ? byProgram.get(program.toLowerCase()) : undefined;
}
