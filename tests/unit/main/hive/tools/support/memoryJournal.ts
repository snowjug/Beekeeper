import { emptyJournal, type JournalStorage } from '@main/hive/tools/files/changes/journal';

/** A store that keeps the document of the record in memory, and can be made to fail to write it or to read it. */
export function memoryStorage() {
  const state = { file: emptyJournal(), failFlush: false, throwOnUpdate: false, flushes: 0 };
  const storage: JournalStorage = {
    get: () => state.file,
    update: (mutate) => {
      if (state.throwOnUpdate) throw new Error('the file is locked');
      const next = mutate(state.file);
      if (next !== undefined) state.file = next;
      return state.file;
    },
    flush: () => {
      state.flushes += 1;
      return Promise.resolve(!state.failFlush);
    },
  };
  return { state, storage };
}
