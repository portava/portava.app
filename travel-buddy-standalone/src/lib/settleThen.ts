/**
 * Run `work`, then `done` whether it succeeded or threw; a failure still
 * reaches the caller. Same as try/finally, which React Compiler cannot compile:
 * one `finally` inside a component makes it skip that whole component.
 */
export async function settleThen(work: () => unknown, done: () => void): Promise<void> {
  try {
    await work();
  } finally {
    done();
  }
}
