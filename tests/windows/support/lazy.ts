/** A thing made at the first ask, so that the checks of a file that share it do not make it twice, and none is made on the way in. */
export function lazy<T>(make: () => T | Promise<T>): {
  /** The thing: made at the first call. A thing that could not be made fails every check that asks for it, with the same reason. */
  get: () => Promise<T>;
  /** The thing if it was made, and nothing if it was not asked for or could not be made: what a teardown asks. */
  made: () => Promise<T | undefined>;
} {
  let making: Promise<T> | undefined;
  return {
    get: () => (making ??= Promise.resolve().then(make)),
    made: () => (making === undefined ? Promise.resolve(undefined) : making.catch(() => undefined)),
  };
}
