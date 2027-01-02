/**
 * The sheets and full screens that lie over the pages now, the newest last.
 *
 * A native <Modal> lies above every page. A link or a tapped notification opened its page below it, and the person
 * saw nothing happen. So whoever opens a page from outside the app closes what covers it first, the way Back does:
 * a sheet that holds something unsaved asks its own question then, and stays until it is answered.
 */
type Cover = { back: () => void; /** May it go now? Asked first, because Back would lose what somebody is typing. */ mayGo?: () => Promise<boolean> };
const covers: Cover[] = [];

/** The time a closing sheet needs to leave; a page or another sheet that comes sooner can stay unreachable on iOS. */
export const COVER_GONE_MS = 320;

export function coverOpened(back: () => void, mayGo?: () => Promise<boolean>): () => void {
  const cover = { back, mayGo };
  covers.push(cover);
  return () => { const at = covers.indexOf(cover); if (at !== -1) covers.splice(at, 1); };
}

/** Null when nothing covers the page. Otherwise it resolves once they are gone, or one of them wants to stay. */
export function closeCovers(): Promise<void> | null {
  return covers.length ? closeFromTheTop() : null;
}

async function closeFromTheTop(): Promise<void> {
  for (let top = covers[covers.length - 1]; top; top = covers[covers.length - 1]) {
    const asked = top;
    if (asked.mayGo && !await asked.mayGo()) return;
    if (!covers.includes(asked)) continue; // closed while the question stood
    asked.back();
    await new Promise<void>((gone) => { setTimeout(gone, COVER_GONE_MS); });
    if (covers.includes(asked)) return;
  }
}
