/**
 * What goes along when the app restarts itself for another language. A restart ends everything that lives only in the
 * memory of the running JavaScript, and the phone then hands the new run the link and the push tap that once opened
 * the app, as if they were new. No phone in here: services register themselves, and the server's tests load some.
 */

/** The push tap that was opened last. Without somebody signed in it is opened once more after the sign-in. */
export interface OpenedTap { key: string | null; signedIn: boolean }

/** For the next run, beside the language (languageStore.ts). It names one restart and holds for the run right after it. */
export interface RestartNote {
  id: string;
  at: number;
  /** Fingerprints of the links that were opened. A link can carry a login, so it is never written down itself. */
  links: string[];
  tap: OpenedTap | null;
}

/** Far longer than a restart takes on a slow phone. */
const RESTART_TAKES_MS = 30_000;
/** Whether something written at `at` can belong to a restart that has just happened. A clock that was set back says no. */
export const justWritten = (at: unknown): boolean => typeof at === 'number' && Date.now() - at >= 0 && Date.now() - at <= RESTART_TAKES_MS;

let restart: string | null = null;
let linksOfLastRun: string[] = [];
let links: string[] = [];
let tap: OpenedTap | null = null;

/** For boot.ts, once, with what the run before has left. Anything but the note of a restart just now counts as none. */
export function beginAfter(note: RestartNote | null | undefined): void {
  if (!note || typeof note.id !== 'string' || !justWritten(note.at)) return;
  restart = note.id;
  linksOfLastRun = links = Array.isArray(note.links) ? note.links : [];
  tap = note.tap ?? null;
}

/** The restart that began this run; null after every other start. */
export const restartThatBeganThisRun = (): string | null => restart;

function fingerprint(url: string): string {
  let hash = 5381;
  for (let i = 0; i < url.length; i += 1) hash = (Math.imul(hash, 33) ^ url.charCodeAt(i)) >>> 0;
  return `${url.length}-${hash.toString(36)}`;
}

/** The run before the restart has opened this link. Only for the link that a run starts with: a new tap is always new. */
export const openedBeforeRestart = (url: string): boolean => linksOfLastRun.includes(fingerprint(url));

/** Notes a link that this run opens. False when the run before the restart has opened it already. */
export function firstOpened(url: string): boolean {
  links = [...links.filter((one) => one !== fingerprint(url)), fingerprint(url)].slice(-5);
  return !openedBeforeRestart(url);
}

export const lastOpenedTap = (): OpenedTap | null => tap;
export function noteOpenedTap(opened: OpenedTap): void { tap = opened; }

/** Somebody who keeps something in memory that a restart would end. */
export interface Stake {
  /** True while something runs or waits that cannot go along. The app then does not restart by itself. */
  busy?: () => boolean | Promise<boolean>;
  /** Hands it to the run after restart `id`. False when that did not work: a person is asked first, nobody is surprised. */
  handOver?: (id: string) => Promise<boolean>;
  /** The restart did not come, so nothing may stay behind. */
  takeBack?: () => Promise<void>;
}
const stakes = new Set<Stake>();
export function onOwnRestart(stake: Stake): () => void {
  stakes.add(stake);
  return () => { stakes.delete(stake); };
}

/** A phone that does not answer must not hold up the person forever. */
async function answered<T>(ask: () => T | Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ask(), new Promise<T>((resolve) => { timer = setTimeout(() => resolve(otherwise), 3_000); })]);
  } catch { return otherwise; } finally { clearTimeout(timer); }
}

export async function somethingWouldBeCutOff(): Promise<boolean> {
  return (await Promise.all([...stakes].map((one) => answered(() => one.busy?.() ?? false, true)))).includes(true);
}

/**
 * Hands everything over. `complete` is false when something could not go along; the note is good either way.
 * `seen`: false while nobody has seen this run yet. Then the next one has to open the link and the tap itself.
 */
export async function handOverToNextRun(seen: boolean): Promise<{ note: RestartNote; complete: boolean }> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const kept = await Promise.all([...stakes].map((one) => answered(() => one.handOver?.(id) ?? true, false)));
  return { note: { id, at: Date.now(), links: seen ? links : [], tap: seen ? tap : null }, complete: !kept.includes(false) };
}

export async function takeBackFromNextRun(): Promise<void> {
  await Promise.all([...stakes].map((one) => answered(() => one.takeBack?.(), undefined)));
}
