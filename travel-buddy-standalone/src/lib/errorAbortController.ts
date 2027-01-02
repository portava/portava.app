/**
 * errorAbortController — an AbortController that remembers the error it was
 * aborted with, on every runtime the app ships to.
 *
 * `controller.abort(error)` then `signal.reason` does NOT work in React Native:
 * RN installs the `abort-controller` package (Libraries/Core/setUpXHR.js), whose
 * `abort()` takes no argument, so `signal.reason` is undefined on a phone while
 * Node and browsers return the error. Code that throws it throws `undefined`.
 * Read `error()` instead.
 */
export interface ErrorAbortController {
  readonly signal: AbortSignal;
  /** The first error wins, as with the standard controller. */
  abort(error: Error): void;
  /** The error it was aborted with, or null while it is live. */
  error(): Error | null;
}

export function errorAbortController(): ErrorAbortController {
  const controller = new AbortController();
  let first: Error | null = null;
  return {
    signal: controller.signal,
    // Recorded before aborting: abort listeners run synchronously and read it.
    abort: (error) => { first ??= error; controller.abort(first); },
    error: () => first,
  };
}
