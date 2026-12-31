/**
 * "2 more memories" is gone once it was pressed. In a browser the keyboard goes on at the first memory that appeared, and
 * not at the top of the page. The same for "Read on" and "Try again", also when their answer is late or never comes.
 * Runs via jest.web.config.js.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { buildTravelStory, type TravelStoryInput } from '../travelStory.ts';
import { PassportStory } from '../PassportStory.tsx';

// NOTE: intentional stub, there is no navigation in Jest.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: the private style of a stamp is read from the server; the stamp itself is what is drawn here.
jest.mock('../../../hooks/useStampStyle.ts', () => ({ useStampStyle: (stamp: unknown) => ({ stamp }) }));

const NOW = Date.parse('2026-12-30T12:00:00Z'), nothing = () => {};
const input = {
  stamps: Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, kind: 'city', label: `Stamp ${i}`, city: 'Tokyo', country: 'Japan', earnedAt: `2026-12-${26 - i}T10:00:00Z`, verification: 'verified' })),
  memories: Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, title: `Memory ${i}`, city: 'Tokyo', country: 'Japan', photoUrl: null, earnedAt: `2026-12-${28 - i}T10:00:00Z` })),
  postcards: [], trips: [], joinedAt: '2025-09-03T10:00:00Z',
} as unknown as TravelStoryInput;

it.each([['2 more memories', /^Memory: Memory 3$/], ['5 more stamps', /^Stamp 4 stamp/]])('"%s" hands the keyboard on to the first new one', async (name, firstNew) => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<PassportStory story={buildTravelStory(input, NOW)} now={NOW} name={null} onOpenStamp={nothing} onOpenMemory={nothing} />); });
  const button = Array.from(host.querySelectorAll<HTMLElement>('[role="button"],button')).find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
  button.focus();
  await act(async () => { button.click(); });
  expect(button.isConnected).toBe(false);
  expect(document.activeElement?.getAttribute('aria-label')).toMatch(firstNew);
  await act(async () => { root.unmount(); }); host.remove();
});

const CITIES = ['Tokyo', 'Lisbon', 'Hanoi', 'Oslo', 'Quito', 'Cairo', 'Seoul', 'Porto', 'Kyoto', 'Lima', 'Accra', 'Turin'];
const journey = (cities: number) => buildTravelStory({
  stamps: CITIES.slice(0, cities).map((city, i) => ({ id: `c${i}`, kind: 'city', label: city, city, country: 'Sample', earnedAt: new Date(NOW - (20 + i * 40) * 864e5).toISOString(), verification: 'verified' })),
  memories: [], postcards: [], trips: [], joinedAt: '2024-09-03T10:00:00Z',
} as unknown as TravelStoryInput, NOW);

describe('a page that grows', () => {
  let host: HTMLElement, root: ReturnType<typeof createRoot>;
  const draw = (props: Partial<React.ComponentProps<typeof PassportStory>> & { story: ReturnType<typeof journey> }) => act(async () => { root.render(<PassportStory now={NOW} name={null} onOpenStamp={nothing} {...props} />); });
  const more = () => host.querySelector<HTMLElement>('[data-testid="passport-story-more"]');
  const retry = () => Array.from(host.querySelectorAll<HTMLElement>('[role="button"],button')).find(b => /load the story$/.test(b.getAttribute('aria-label') ?? ''));
  const press = (button: HTMLElement) => act(async () => { button.focus(); button.click(); });
  const at = () => document.activeElement === document.body ? 'the top of the page' : document.activeElement?.textContent;
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); jest.useRealTimers(); });

  it('"Read on" hands the keyboard to the first new chapter, while the button stays and when it is gone', async () => {
    await draw({ story: journey(12) });
    await press(more()!);
    expect(more()).not.toBeNull();
    expect(at()).toBe(CITIES[4]);
    await press(more()!);
    expect(more()).toBeNull();
    expect(at()).toBe(CITIES[10]);
  });

  it('waits for chapters that are still on the server, and leaves whoever has moved on where they are', async () => {
    for (const movedOn of [false, true]) {
      await draw({ story: journey(3), hasMore: true, onLoadMore: nothing });
      await press(more()!);
      await draw({ story: journey(3), hasMore: true, loadingMore: true, onLoadMore: nothing });
      expect(more()!.textContent).toContain('Looking further back');
      const stamp = host.querySelector<HTMLElement>('[aria-label^="Tokyo stamp"]')!;
      if (movedOn) await act(async () => { stamp.focus(); });
      await draw({ story: journey(5) });
      if (movedOn) expect(document.activeElement).toBe(stamp); else expect(at()).toBe(CITIES[3]);
      await act(async () => { root.unmount(); });
      root = createRoot(host);
    }
  });

  it('says that older stamps did not load, and does not say it before somebody asked', async () => {
    const story = journey(3);
    await draw({ story, hasMore: true, onLoadMore: nothing });
    expect(more()!.textContent).toContain('Read on');
    await press(more()!);
    await draw({ story, hasMore: true, loadingMore: true, onLoadMore: nothing });
    expect(more()!.textContent).not.toContain('did not load');
    await draw({ story, hasMore: true, onLoadMore: nothing });
    expect(more()!.textContent).toBe('Try againOlder stamps did not load.');
  });

  it('"Try again" says that it is trying, comes back when nothing arrives, and hands the keyboard on when it worked', async () => {
    jest.useFakeTimers();
    const story = journey(2), asked = jest.fn();
    await draw({ story, unreadable: true, onRetry: asked });
    await press(retry()!);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(retry()!.textContent).toBe('Trying again');
    expect(retry()!.getAttribute('aria-busy')).toBe('true');
    expect(host.textContent).toContain('Part of your story did not load.');
    await act(async () => { jest.advanceTimersByTime(10000); });
    expect(retry()!.textContent).toBe('Try again');
    await press(retry()!);
    // One part was answered, the other one is still being read.
    await draw({ story: journey(2), unreadable: true, onRetry: asked });
    expect(retry()!.textContent).toBe('Trying again');
    // It takes its time. The button can be pressed again, and still the keyboard is not lost when the answer is there.
    await act(async () => { jest.advanceTimersByTime(4000); });
    expect(retry()!.textContent).toBe('Try again');
    await draw({ story: journey(3), onRetry: asked });
    expect(retry()).toBeUndefined();
    expect(at()).toBe('The storyso far');
  });
});

it('a browser reads out the days of a trip, the words of a memory, the place of a postcard and how far "Read on" goes', async () => {
  const story = buildTravelStory({
    stamps: CITIES.slice(0, 6).map((city, i) => ({ id: `c${i}`, kind: 'city', label: city, city, country: 'Sample', earnedAt: new Date(NOW - (20 + i * 40) * 864e5).toISOString(), verification: 'verified' })),
    memories: [{ id: 'm', title: 'Night market', description: 'Rain until ten.', city: 'Tokyo', country: 'Japan', photoUrl: null, earnedAt: '2026-12-11T10:00:00Z' }],
    postcards: [1, 2, 3].map(i => ({ id: `p${i}`, caption: `Card ${i}`, locationCity: 'Tokyo', locationCountry: 'Japan', mediaUrls: [], createdAt: `2026-12-1${i}T09:00:00Z` })),
    trips: [{ id: 't', title: 'Autumn in Tokyo', destinationCity: 'Tokyo', destinationCountry: 'Japan', startDate: '2026-12-08', endDate: '2026-12-14', status: 'completed' }],
    joinedAt: '2024-09-03T10:00:00Z',
  } as unknown as TravelStoryInput, NOW);
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host), names = () => Array.from(host.querySelectorAll('[aria-label]')).map(e => e.getAttribute('aria-label') ?? '');
  await act(async () => { root.render(<PassportStory story={story} now={NOW} name={null} onOpenStamp={nothing} onOpenMemory={nothing} />); });
  expect(names()).toContain('Memory: Night market, Rain until ten.');
  expect(names()).toContain('Postcard: Card 1, Tokyo, Japan');
  expect(names()).toContain('Trip: Autumn in Tokyo, Dec 8 to Dec 14');
  expect(names()).toContain('Read on, 2 earlier chapters, back to Cairo');
  await act(async () => { root.render(<PassportStory story={story} now={NOW} name={null} onOpenStamp={nothing} loadingMore onLoadMore={nothing} hasMore />); });
  expect(host.querySelector('[data-testid="passport-story-more"]')!.getAttribute('aria-busy')).toBe('true');
  await act(async () => { root.unmount(); }); host.remove();
});

it('a browser reads out the place of the postcard that is the picture of a chapter, and that it is a video', async () => {
  const story = buildTravelStory({
    stamps: [], memories: [], trips: [], joinedAt: '2024-09-03T10:00:00Z',
    postcards: [{ id: 'p', caption: 'Shoes off', locationName: 'Kamakura beach', locationCity: 'Kamakura', locationCountry: 'Japan', mediaUrl: 'https://media.test/beach.mp4', media: [{ url: 'https://media.test/beach.mp4', media_type: 'video', thumbnail_url: 'https://media.test/beach.jpg' }], createdAt: '2026-10-01T09:00:00Z' }],
  } as unknown as TravelStoryInput, NOW);
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<PassportStory story={story} now={NOW} name={null} onOpenStamp={nothing} />); });
  expect(Array.from(host.querySelectorAll('[aria-label^="Postcard: Shoes off"]')).map(e => e.getAttribute('aria-label'))).toContain('Postcard: Shoes off, Kamakura beach, Kamakura, Video');
  await act(async () => { root.unmount(); }); host.remove();
});

it('a stop of the keyboard that a floating bar covers comes to the middle, and one that can be seen stays where it is', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host), wait = () => act(async () => { await new Promise(done => setTimeout(done, 40)); });
  await act(async () => { root.render(<PassportStory story={buildTravelStory(input, NOW)} now={NOW} name={null} onOpenStamp={nothing} onOpenMemory={nothing} />); });
  const [seen, covered] = Array.from(host.querySelectorAll<HTMLElement>('[aria-label^="Memory: "]')), bar = document.createElement('nav'), came: string[] = [];
  const doc = document as unknown as { elementFromPoint?: unknown }, before = doc.elementFromPoint;
  const box = (top: number) => () => ({ left: 20, right: 300, top, bottom: top + 104 }) as DOMRect;
  seen.getBoundingClientRect = box(100); covered.getBoundingClientRect = box(412);
  // The bar of the tabs floats from 510 to 556. It lies on the lowest 6 of the second one, and further down the page can be seen again.
  doc.elementFromPoint = (_x: number, y: number) => (y > 510 && y < 556 ? bar : y < 300 ? seen.firstElementChild : covered);
  for (const at of [seen, covered]) {
    const matches = at.matches.bind(at);
    at.matches = (what: string) => (what === ':focus-visible' ? true : matches(what));
    at.scrollIntoView = options => { came.push(`${at.getAttribute('aria-label')} ${(options as ScrollIntoViewOptions).block}`); };
    await act(async () => { at.focus(); }); await wait();
  }
  expect(came).toEqual([`${covered.getAttribute('aria-label')} center`]);
  // The mouse has pressed it where it is.
  covered.matches = () => false;
  await act(async () => { covered.blur(); covered.focus(); }); await wait();
  expect(came).toHaveLength(1);
  doc.elementFromPoint = before;
  await act(async () => { root.unmount(); }); host.remove();
});
