import { errorCopy } from '../../../lib/errorCopy.ts';

/** A change of the plan that the server did not make. It keeps the server's own words for the person, when it sent any. */
export class PlanChangeError extends Error {
  readonly status: number;
  readonly sentence: string | null;
  constructor(what: string, status: number, body: { message?: unknown } | null) {
    const said = body?.message;
    const sentence = typeof said === 'string' && said.trim() ? said : null;
    super(sentence ?? `${what} ${status}`);
    this.status = status;
    this.sentence = sentence;
  }
}

/** What to tell the person: the server's words when they are written for people, else the given ones, as when it sent none or was not reached. */
export function planChangeWords(e: unknown, otherwise: string): string {
  return e instanceof PlanChangeError && e.sentence !== null ? errorCopy(e.sentence, otherwise) : otherwise;
}
