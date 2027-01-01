/** The travel story only sorts what the passport holds. It never puts a thing where the data does not. */
import type { PassportPostcard } from '../../../types/models.ts';
import type { PassportProjectionView } from '../../../services/passportProjection.ts';
import { buildTravelStory, chapterMonths, daysUntil, listWords, timeBetween, tripDays, type StoryStamp, type StoryTrip, type TravelStoryInput } from '../travelStory.ts';
import { visitorStory } from '../visitorStory.ts';
import { travelerSentences } from '../travelerWords.ts';
import { passCover } from '../passCover.ts';
import { drawMap, mapHeight } from '../mapProjection.ts';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const stamp = (id: string, city: string | null, earnedAt: string | null, extra: Partial<StoryStamp> = {}): StoryStamp =>
  ({ id, kind: 'city', label: city ?? 'First Host', city, country: city ? 'Japan' : null, earnedAt, ...extra }) as StoryStamp;
const card = (id: string, city: string | null, createdAt: string, extra: Partial<PassportPostcard> = {}) =>
  ({ id, userId: 'u', mediaUrl: `https://x.test/${id}.jpg`, media: [], caption: null, locationCity: city, locationCountry: 'Japan', createdAt, ...extra }) as unknown as PassportPostcard;
const trip = (id: string, city: string | null, startDate: string | null, endDate: string | null, extra: Partial<StoryTrip> = {}): StoryTrip =>
  ({ id, title: id, destinationCity: city, destinationCountry: null, startDate, endDate, status: 'upcoming', ...extra });
const build = (input: Partial<TravelStoryInput>) => buildTravelStory({ stamps: [], postcards: [], memories: [], trips: [], ...input }, NOW);

describe('chapters', () => {
  it('are one place in one time, the newest first', () => {
    const story = build({
      stamps: [stamp('a', 'Osaka', '2026-11-02T10:00:00Z'), stamp('b', 'Seoul', '2026-09-20T10:00:00Z')],
      postcards: [card('c', 'osaka, Japan', '2026-11-05T10:00:00Z')],
    });
    expect(story.chapters.map(c => c.city)).toEqual(['osaka', 'Seoul']);
    expect(story.chapters[0].stamps).toHaveLength(1);
    expect(story.chapters[0].postcards).toHaveLength(1);
  });

  it('begin again when the traveler came back much later', () => {
    const story = build({ stamps: [stamp('a', 'Osaka', '2026-11-02T10:00:00Z'), stamp('b', 'Osaka', '2025-03-02T10:00:00Z')] });
    expect(story.chapters.map(c => c.stamps.map(s => s.id))).toEqual([['a'], ['b']]);
  });

  it('leave out what names no city, and count it', () => {
    const story = build({ stamps: [stamp('a', null, '2026-11-02T10:00:00Z')], postcards: [card('b', null, '2026-11-02T10:00:00Z')] });
    expect(story.chapters).toEqual([]);
    expect(story.unplaced).toBe(2);
    expect(story.blank).toBe(false);
  });

  it('never tell a stamp that is still locked, or a trip that was called off', () => {
    const story = build({
      stamps: [stamp('a', 'Osaka', '2026-11-02T10:00:00Z', { locked: true })],
      trips: [trip('t', 'Seoul', '2026-09-01', '2026-09-04', { status: 'cancelled' })],
    });
    expect(story.chapters).toEqual([]);
    expect(story.blank).toBe(true);
  });

  it('say no date where nothing in them has one', () => {
    const [only] = build({ stamps: [stamp('a', 'Osaka', null)] }).chapters;
    expect(only.to).toBeNull();
    expect(chapterMonths(only.from, only.to)).toBeNull();
  });

  it('open with the place the traveler is in, and with the last visit when it is recent', () => {
    const visit = [stamp('a', 'Tokyo', '2026-12-20T10:00:00Z'), stamp('b', 'Osaka', '2026-12-28T10:00:00Z')];
    const here = build({ stamps: visit, currentCity: 'Tokyo' }).chapters;
    expect(here.map(c => [c.city, c.now, c.stamps.length])).toEqual([['Tokyo', true, 1], ['Osaka', false, 1]]);
    const long = build({ stamps: [stamp('a', 'Tokyo', '2025-01-20T10:00:00Z')], currentCity: 'Tokyo' }).chapters;
    expect(long.map(c => [c.now, c.stamps.length])).toEqual([[true, 0], [false, 1]]);
    const undated = build({ stamps: [stamp('a', 'Tokyo', null)], currentCity: 'Tokyo' }).chapters;
    expect(undated.map(c => [c.now, c.stamps.length])).toEqual([[true, 0], [false, 1]]);
    expect(new Set(undated.map(c => c.key)).size).toBe(2);
  });

  it('take the words and the picture of the postcard that was pinned', () => {
    const [only] = build({ postcards: [
      card('a', 'Tokyo', '2026-12-20T10:00:00Z', { caption: 'Later' }),
      card('b', 'Tokyo', '2026-12-18T10:00:00Z', { caption: 'First', pinnedAt: '2026-12-21T10:00:00Z' }),
    ] }).chapters;
    expect(only.words?.id).toBe('b');
    expect(only.photo?.postcard?.id).toBe('b');
  });
});

describe('what comes next', () => {
  it('is the nearest trip that has not begun', () => {
    const story = build({ trips: [trip('later', 'Lisbon', '2027-03-01', '2027-03-05'), trip('soon', 'Kyoto', '2027-01-19', '2027-01-25'), trip('on', 'Tokyo', '2026-12-28', '2027-01-04')] });
    expect(story.next?.id).toBe('soon');
    expect(story.laterTrips).toBe(1);
    expect(story.chapters.map(c => c.city)).toEqual(['Tokyo']);
    expect(daysUntil(story.next!, NOW)).toBe(20);
  });

  it('ignores a draft', () => {
    expect(build({ trips: [trip('d', 'Kyoto', null, null, { status: 'draft' })] })).toMatchObject({ next: null, blank: true });
  });
});

describe('the words between chapters', () => {
  const at = (from: string, to = from) => ({ from: Date.parse(from), to: Date.parse(to) }) as never;
  it.each([
    ['2026-12-20', '2026-12-18', 'the same week'], ['2026-12-20', '2026-12-10', 'a week earlier'], ['2026-12-20', '2026-11-20', 'a month earlier'],
    ['2026-12-20', '2026-08-20', '4 months earlier'], ['2026-12-20', '2025-12-10', 'a year earlier'], ['2026-12-20', '2026-12-25', null],
  ])('%s after %s: %s', (later, earlier, words) => { expect(timeBetween(at(later), at(earlier))).toBe(words); });

  it('hold no dash', () => {
    const words = [chapterMonths(Date.parse('2025-12-10T12:00:00Z'), Date.parse('2026-01-10T12:00:00Z')), chapterMonths(Date.parse('2026-10-10T12:00:00Z'), Date.parse('2026-11-10T12:00:00Z')), tripDays({ startDate: '2026-12-28', endDate: '2027-01-04' })];
    expect(words).toEqual(['December 2025 to January 2026', 'October to November 2026', 'Dec 28 to Jan 4']);
    expect(listWords(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

describe('the story as a visitor reads it', () => {
  const profile = { id: 'p1', createdAt: '2025-09-03T10:00:00Z' } as never;
  const projection = {
    userId: 'p1', restricted: false, stats: { stamps: 9 }, memories: [{ id: 'm', title: 'Ridge', city: 'Tokyo', country: 'Japan', photoUrl: null, earnedAt: '2026-12-26T10:00:00Z' }],
    recentStamps: [{ name: 'Tokyo', city: 'Tokyo', country: 'Japan', earnedAt: '2026-12-25T10:00:00Z', verification: 'verified', artworkUrl: null }], upcomingPlans: [],
  } as unknown as PassportProjectionView;

  it('is told from what the server sent this visitor, and counts what it did not send', () => {
    const told = visitorStory(profile, [], projection, 'Tokyo');
    expect(told.olderStamps).toBe(8);
    const [only] = buildTravelStory(told.input, NOW).chapters;
    expect([only.city, only.now, only.stamps[0].verification, only.memories.length]).toEqual(['Tokyo', true, 'verified', 1]);
  });

  it.each([
    ['is restricted', { ...projection, restricted: true }], ['belongs to somebody else', { ...projection, userId: 'p2' }], ['never came', null],
  ])('tells nothing from a projection that %s', (_why, given) => {
    const told = visitorStory(profile, [], given as PassportProjectionView | null, null);
    expect(told.olderStamps).toBe(0);
    expect(buildTravelStory(told.input, NOW).blank).toBe(true);
  });
});

describe('who the traveler is', () => {
  it('is said in their own choices, and an empty profile says nothing', () => {
    const said = travelerSentences({ travelStyles: ['Slow travel', 'Adventure'], travelPace: 'slow', travelGroupStyle: ['solo', 'small_group'], spokenLanguages: ['English'], lookingFor: ['food'], homeCity: 'Lagos' } as never);
    expect(said.map(line => `${line.lead} ${line.words}`)).toEqual([
      'Goes for slow travel and adventure', 'Travels solo or in a small group, slow and relaxed', 'Speaks English', 'Looks for food and drink', 'Calls Lagos home',
    ]);
    expect(travelerSentences({} as never)).toEqual([]);
  });

  it('never tells a visitor with whom, whichever form the answer came from', () => {
    const read = (profile: object, visitor: boolean) => travelerSentences(profile as never, null, visitor).map(line => `${line.lead} ${line.words}`);
    expect(read({ travelGroupStyle: ['solo'], travelPace: 'slow' }, true)).toEqual(['Travels slow and relaxed']);
    expect(read({ travelGroupStyle: ['couple'] }, true)).toEqual([]);
    for (const travelStyle of ['solo', 'couple', 'group', 'business']) expect(read({ travelStyle }, true)).toEqual([]);
    expect(read({ travelStyle: 'solo', travelStyles: ['Adventure'] }, true)).toEqual(['Goes for adventure']);
  });

  it('reads the one answer of the first form as how the traveler goes, not as what they go for', () => {
    const own = (profile: object) => travelerSentences(profile as never).map(line => `${line.lead} ${line.words}`);
    expect(own({ travelStyle: 'solo', travelPace: 'packed' })).toEqual(['Travels solo, with the days packed']);
    expect(own({ travelStyle: 'business' })).toEqual(['Travels for business']);
    expect(own({ travelStyle: 'group', travelGroupStyle: ['couple'] })).toEqual(['Travels as a couple']);
    expect(own({ travelStyle: 'Slow travel' })).toEqual(['Goes for slow travel']);
  });

  it('does not repeat the place that the identity page prints', () => {
    expect(travelerSentences({ homeCity: 'Bergen' } as never, 'Bergen, Norway')).toEqual([]);
  });
});

describe('the picture on a pass', () => {
  it('is the cover of the trip, the photograph of the city, or the wing of a plane, never another city', () => {
    expect(passCover({ destinationCity: 'Tokyo', coverUrl: 'https://x.test/c.jpg' })).toBe('https://x.test/c.jpg');
    expect(passCover({ destinationCity: 'Tokyo' })).toBeNull();
    const wing = passCover({ destinationCity: 'Sapporo' });
    expect(wing).toMatch(/^https:/);
    expect(passCover({ destinationCity: 'Nowhere at all' })).toBe(wing);
  });
});

describe('the drawn map', () => {
  const pin = (key: string, lat: number, lng: number) => ({ key, lat, lng });
  it('keeps every pin in the box and apart from the others', () => {
    const { pins } = drawMap([pin('a', 35, 139), pin('b', 35, 139), pin('c', 37, 127), pin('d', 38, -9), pin('e', 19, -99)], 343, 230, 48, 44);
    for (const p of pins) { expect(p.x).toBeGreaterThan(0); expect(p.x).toBeLessThan(343); expect(p.y).toBeGreaterThan(0); expect(p.y).toBeLessThan(230); }
    expect(Math.hypot(pins[0].x - pins[1].x, pins[0].y - pins[1].y)).toBeGreaterThan(40);
  });
  it('is low for the whole world and taller for one part of it', () => {
    const world = mapHeight([pin('a', 35, 139), pin('b', 19, -99)], 343), region = mapHeight([pin('a', 35, 139), pin('b', 37, 127)], 343);
    expect(world).toBeLessThan(region);
    expect(region).toBeLessThanOrEqual(343);
    expect(mapHeight([], 720)).toBeLessThanOrEqual(420);
  });
});
