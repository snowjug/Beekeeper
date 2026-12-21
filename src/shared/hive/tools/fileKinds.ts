/**
 * The kinds of file that a person names ("photos", "spreadsheets"), and the extensions that each comes to. A file is of one kind at most: an extension
 * is in one list only, so that sorting files by kind (the downloads folder) and looking for them by kind (a request) agree.
 */

export const FILE_KIND_NAMES = [
  'document',
  'spreadsheet',
  'presentation',
  'image',
  'video',
  'audio',
  'archive',
  'installer',
] as const;
export type FileKindName = (typeof FILE_KIND_NAMES)[number];

const EXTENSIONS: Readonly<Record<FileKindName, readonly string[]>> = {
  // What a person calls a document: written text, a PDF included.
  document: ['.doc', '.docx', '.odt', '.rtf', '.txt', '.md', '.pdf'],
  spreadsheet: ['.xls', '.xlsx', '.ods', '.csv', '.tsv'],
  presentation: ['.ppt', '.pptx', '.odp', '.key'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.heic', '.tif', '.tiff', '.svg'],
  video: ['.mp4', '.mov', '.mkv', '.avi', '.wmv', '.webm', '.m4v'],
  audio: ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.wma'],
  archive: ['.zip', '.7z', '.rar', '.tar', '.gz', '.tgz'],
  // Listed and sorted, never run.
  installer: ['.exe', '.msi', '.msix', '.appx'],
};

export function extensionsOfKind(kind: FileKindName): readonly string[] {
  return EXTENSIONS[kind];
}

const KIND_OF_EXTENSION: ReadonlyMap<string, FileKindName> = new Map(
  FILE_KIND_NAMES.flatMap((kind) =>
    EXTENSIONS[kind].map((extension): [string, FileKindName] => [extension, kind]),
  ),
);

/** The extension of a file name, lower case and with its dot, or null for a name that has none (`.gitignore` has none: it is all name). */
export function extensionOfFileName(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot).toLowerCase();
}

/** The kind that a file name is of, by its extension, or null for one that is of no kind that is known. */
export function kindOfFileName(name: string): FileKindName | null {
  const extension = extensionOfFileName(name);
  return extension === null ? null : (KIND_OF_EXTENSION.get(extension) ?? null);
}
