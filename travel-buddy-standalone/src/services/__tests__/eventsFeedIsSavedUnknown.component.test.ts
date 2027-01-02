/**
 * census-trust (wave 5, 2026-10-18) — event reads: GET /api/events answers
 * `isSaved: null` when the viewer's saved state could not be read (a bookmark is
 * side data: the feed is kept, the flag is UNKNOWN). The client must never turn
 * that null into a filled or an empty bookmark claim.
 *
 * The events tab draws its bookmarks from the saved list (GET /events/saved ->
 * `savedIds`). The list screen has no saved list: it reads the feed item's flag,
 * and offers the bookmark only where the flag is true or false. The card draws no
 * bookmark at all without the action, so an unknown one shows none. This file pins
 * that every read of the flag handles the unknown on purpose, and the type that
 * says null can arrive.
 *
 * NOTE: named `.component.test.ts` so the jest `test:component` pattern runs it.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== '__tests__' && e.name !== 'node_modules' && e.name !== '__fixtures__') out.push(...walk(rel));
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}

/** Client modules that hold event FEED items (they call the list services or name the list item type). */
const FEED_CONSUMERS = [...walk('app'), ...walk('src')].filter((rel) =>
  /\b(listEvents|listFollowingEvents|listCircleEvents|EventListItem)\b/.test(read(rel)),
);

describe('GET /events `isSaved: null` (unknown) never becomes a bookmark claim', () => {
  it.each(['EventListItem', 'EventDetail'])('%s admits null and says what it means', (name) => {
    const src = read('src/services/events.ts');
    const fields = src.split('export interface ' + name + ' extends EventSummary {')[1]?.split('\n}')[0];
    const decl = fields?.split('\n').find((l) => /^\s*isSaved\?:/.test(l)) ?? '';
    expect(decl).toMatch(/isSaved\?: boolean \| null;/);
    expect(decl).toMatch(/UNKNOWN/);
  });

  it('every read of `isSaved` off a feed item tells the unknown from false', () => {
    expect(FEED_CONSUMERS.length).toBeGreaterThanOrEqual(3); // vacuity: the tab, the list screen, the service
    const reads = FEED_CONSUMERS.flatMap((rel) =>
      read(rel).split('\n').flatMap((l) => (l.match(/\S*\.isSaved\b(?:\s*===\s*\S+)?/g) ?? []).map((r) => `${rel} ${l.includes("typeof " + r.split(' ')[0].replace(/^.*\{/, '')) ? 'typeof' : r}`)),
    );
    for (const r of reads) expect(r).toMatch(/ typeof$|\.isSaved === true/);
    expect(new Set(reads.map((r) => r.split(' ')[0]))).toEqual(new Set(['app/events/list.tsx', 'src/components/media/useRoamWeave.ts'])); // Roam keeps a hidden event only when it is known to be saved, and draws no bookmark from it
  });

  it('the events tab draws every bookmark from the saved list, and the list screen only a known one', () => {
    const tab = read('app/(tabs)/events.tsx');
    const props = [...tab.matchAll(/isSaved=\{([^}]*\})?[^}]*\}/g)].map((m) => m[0]);
    expect(props.length).toBeGreaterThan(0);
    for (const p of props) expect(p).toMatch(/^isSaved=\{savedIds\.has\(/);
    const list = read('app/events/list.tsx');
    expect([...list.matchAll(/isSaved=\{[^}]*\}/g)].map((m) => m[0])).toEqual(['isSaved={ev.isSaved === true}']);
    expect(list).toContain("onToggleSave={typeof ev.isSaved === 'boolean' ? () => toggleSave(ev) : undefined}");
    // The card draws the bookmark only together with its action.
    expect(read('src/components/EventDiscoveryCard.tsx')).toMatch(/\{onToggleSave && \(\s*<Pressable/);
  });
});
