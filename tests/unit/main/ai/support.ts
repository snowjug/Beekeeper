/**
 * What the tests of the language-model adapters share: a body that is made as it is read, so that a test can tell how
 * much of a very large answer a reader really took.
 */

export interface LazyBody {
  body: ReadableStream<Uint8Array>;
  state: {
    /** How many pieces were asked for (made) so far. */
    made: number;
    /** Whether the reader gave up on the body before its end. */
    cancelled: boolean;
  };
}

/** `count` pieces, each made when the reader asks for it. Nothing is held ready beyond the one the stream reads ahead. */
export function lazyBody(count: number, make: (index: number) => string): LazyBody {
  const encoder = new TextEncoder();
  const state = { made: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.made >= count) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(make(state.made)));
      state.made += 1;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}
