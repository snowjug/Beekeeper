/**
 * The file of a document is there and cannot be read now (a program has it open, or the user may not read it), and the document is asked to be changed. It is never changed then: what is
 * changed would be written over a file that was not read, or would not be written at all, and the user would be told that it was saved. The message says nothing of the file.
 */
export class StoreLockedError extends Error {
  constructor() {
    super(
      'The file is in use by another program and cannot be read, so nothing is saved to it. Try again in a moment.',
    );
    this.name = 'StoreLockedError';
  }
}
