/**
 * The program that looks at the screen and works it for the Queen, as it is pinned. Beekeeper does not write that
 * part itself: it downloads DeskDive (an open-source program, MIT or Apache-2.0) once, from its releases, checks the
 * download against the sum that is written here and again checks the program inside it, and only ever starts that
 * exact file. A new version is a change of this file, reviewed like any other.
 */

export interface EngineArtifact {
  /** Where the archive comes from. */
  url: string;
  archiveBytes: number;
  /** SHA-256 of the archive, in lower-case hexadecimal. */
  archiveSha256: string;
  /** The one file in the archive that is the program. */
  file: string;
  fileBytes: number;
  /** SHA-256 of the program itself. */
  fileSha256: string;
}

export interface EngineSpec {
  id: 'deskdive';
  version: string;
  name: string;
  license: string;
  homepage: string;
  artifact: EngineArtifact;
}

export const DESKDIVE_VERSION = '0.3.0';

const RELEASE = `https://github.com/lymvista/DeskDive/releases/download/v${DESKDIVE_VERSION}`;

/** Windows on an x64 PC: the one place Beekeeper runs, so the one build that is pinned. */
export const DESKDIVE_WINDOWS_X64: EngineSpec = {
  id: 'deskdive',
  version: DESKDIVE_VERSION,
  name: 'DeskDive',
  license: 'MIT or Apache-2.0',
  homepage: 'https://github.com/lymvista/DeskDive',
  artifact: {
    url: `${RELEASE}/deskdive-x86_64-pc-windows-msvc.zip`,
    archiveBytes: 5_742_948,
    archiveSha256: 'b5cc60c79c134f44f46b2bf4dd5660092c7e0c5d501e1eed46d59fa72b4c2926',
    file: 'deskdive.exe',
    fileBytes: 13_872_128,
    fileSha256: 'ec4be660b61f09675adb0bf3c495591b9e35792ae4e61966b9d656b787faca6e',
  },
};

/** The pinned program for this computer, or null where there is none (Beekeeper runs on Windows x64 only). */
export function engineSpecFor(platform: string, arch: string): EngineSpec | null {
  return platform === 'win32' && arch === 'x64' ? DESKDIVE_WINDOWS_X64 : null;
}

export const ENGINE_STATES = ['missing', 'downloading', 'extracting', 'ready', 'error'] as const;
export type EngineInstallState = (typeof ENGINE_STATES)[number];

/** What Settings shows of the screen engine. */
export interface EngineStatus {
  state: EngineInstallState;
  /** False on a computer the program is not pinned for: there is nothing to download. */
  supported: boolean;
  version: string;
  name: string;
  license: string;
  homepage: string;
  /** The size of the download. */
  totalBytes: number;
  receivedBytes: number;
  bytesPerSecond: number;
  etaSeconds: number | null;
  /** What went wrong, in words for the user. */
  message?: string;
}
