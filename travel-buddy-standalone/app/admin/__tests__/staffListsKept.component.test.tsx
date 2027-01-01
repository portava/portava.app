/**
 * Staff lists and sheets after a request that failed: what was read stays, and the page says what is missing.
 *
 *   K1  featured posts and Portava posts: a next page without an answer leaves the rows, and is offered again below them
 *   K2  a refusal (403) of the next page still takes the rows away: this account may no longer see them
 *   K3  a refresh without an answer leaves the rows and says so above them
 *   K4  visuals: a refresh of the overview that failed says from when the figures are
 *   K5  visuals: the sheet of a visual stays open after an action that failed, and closes after one that worked
 *   K6  visuals: nothing is called queued when the server made nothing
 *   K7  visuals: a prompt that was opened is folded again for the next visual
 *   K8  the question before a post is taken down says which post
 *   K9  "Escalate" on a pending gem says that it hides the gem; on a post it does not
 *   K10 a refresh that answers late is not dropped when somebody reaches the end of the list meanwhile, and nor is the next page
 *   K11 another filter chosen while a refresh is under way does not leave the rows of the old filter there
 *   K12 a post without words has a name of its own on its buttons and in the question
 *   K13 visuals: a list is read again after an action, and a sheet whose action got no answer says so
 *   K14 visuals: an older read of the overview that answers late puts no switch back
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Featured from '../featured.tsx';
import AdminMedia from '../media/index.tsx';
import PortavaPosts from '../portava-posts.tsx';
import AdminVisuals from '../visuals/index.tsx';

// NOTE: intentionally exhaustive; the real router leaks its global state between test files.
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn(), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true } }));
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; who may open an admin page has its own suites.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: jest.fn() }));
jest.mock('../../../src/context/SessionContext', () => ({ ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ isAuthed: true, loading: false, userId: 'admin-test', roleLoaded: true, role: 'admin' }) }));
// NOTE: intentionally exhaustive; the image layer is not under test.
jest.mock('../../../src/components/CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../../../src/services/apiToken', () => ({ ...jest.requireActual('../../../src/services/apiToken'), freshToken: async () => 'synthetic-token' }));

type Reply = { status: number; body: unknown } | 'lost' | Promise<{ status: number; body: unknown }>;
const ok = (body: unknown): Reply => ({ status: 200, body });
let reply: (path: string, method: string) => Reply;
let sent: string[];
const reads: string[] = [];
const realFetch = globalThis.fetch;
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
const press = async (element: any) => { await fireEvent.press(element); await settle(); };
const asked = () => (Alert.alert as jest.Mock).mock.calls;
const choose = async (words: string) => { await act(async () => { await asked().at(-1)![2].find((b: { text: string }) => b.text === words).onPress?.(); }); await settle(); };
const toEnd = async () => { const [list] = screen.container.queryAll((el) => typeof el.props.onEndReached === 'function'); await act(async () => { list!.props.onEndReached({ distanceFromEnd: 0 }); }); await settle(); };
const pull = async () => { const [list] = screen.container.queryAll((el) => !!el.props.refreshControl?.props?.onRefresh); await act(async () => { list!.props.refreshControl.props.onRefresh(); }); await settle(); };

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  sent = []; reads.length = 0;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/admin\//, ''), method = init?.method ?? 'GET';
    if (method === 'GET') reads.push(path); else sent.push(`${method} ${path}`);
    const answer = await reply(path, method);
    if (answer === 'lost') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; jest.restoreAllMocks(); });

const at = '2026-01-02T03:04:05Z';
const LONG = 'Morning at the river market, where the first boats arrive before the sun is up';
const featured = (n: number) => ({ id: `f${n}`, postId: `p${n}`, category: 'festival', featuredAt: at, approvedBy: null, status: 'live', creatorPermissionRequestedAt: null, creatorPermissionGrantedAt: null, createdAt: at,
  post: { id: `p${n}`, content: `Synthetic post ${n}`, authorId: 'a', primaryMediaType: null, city: null, likeCount: 0, saveCount: 0 } });
const post = (n: number) => ({ id: `p${n}`, content: `Synthetic post ${n}`, caption: null, postStatus: 'published', status: 'published', createdAt: at, tags: [], media: [], mediaUrls: [], likeCount: 0, commentCount: 0 });
const pageOf = (path: string) => Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);

/** An answer that comes when the test says so. */
const late = () => { let give!: (r: { status: number; body: unknown }) => void; const reply_ = new Promise<{ status: number; body: unknown }>((done) => { give = done; }); return { reply: reply_, give: async (body: unknown) => { give({ status: 200, body }); await settle(); } }; };

describe.each([
  ['featured posts', Featured, (page: number) => ({ items: [featured(page)], total: 60, page })],
  ['Portava posts', PortavaPosts, (page: number) => ({ posts: [post(page)], total: 60, page, limit: 30 })],
])('%s', (_name, Screen, answer) => {
  const first = () => screen.queryByText(/Synthetic post 1/), second = () => screen.queryByText(/Synthetic post 2/);
  let second_: Reply;
  const start = async (then: Reply) => {
    second_ = then;
    reply = (path) => (pageOf(path) === 2 ? second_ : ok(answer(1)));
    await render(<Screen />); await settle();
    await waitFor(() => expect(first()).toBeTruthy());
  };

  it('K1 a next page without an answer leaves the rows and is offered again below them', async () => {
    await start('lost');
    await toEnd();
    expect(first()).toBeTruthy();
    expect(screen.getByTestId('admin-more-failed')).toBeTruthy();
    const before = reads.length;
    await toEnd();
    expect(reads).toHaveLength(before); // only on "Try again"

    second_ = ok(answer(2));
    const again = screen.getByText('Try again');
    await fireEvent.press(again); await fireEvent.press(again); // the second press comes while the first is under way
    await settle();
    expect(reads).toHaveLength(before + 1);
    expect(first()).toBeTruthy();
    expect(second()).toBeTruthy();
    expect(screen.queryByTestId('admin-more-failed')).toBeNull();
  });

  it('K2 a refusal of the next page takes the rows away', async () => {
    await start({ status: 403, body: { error: 'forbidden' } });
    await toEnd();
    expect(first()).toBeNull();
    expect(screen.queryByTestId('admin-more-failed')).toBeNull();
  });

  it('K3 a refresh without an answer leaves the rows and says so', async () => {
    await start(ok(answer(2)));
    reply = () => 'lost';
    await pull();
    expect(first()).toBeTruthy();
    expect(screen.getByText('The last request failed. These rows were read before it.')).toBeTruthy();
    reply = () => ok(answer(1));
    await press(screen.getByText('Try again'));
    expect(screen.queryByText(/^The last request failed/)).toBeNull();
    expect(first()).toBeTruthy();
  });

  it('K10 keeps a late refresh when the end of the list is reached meanwhile', async () => {
    await start(ok(answer(2)));
    const slow = late(), before = reads.length;
    reply = (path) => (pageOf(path) === 2 ? ok(answer(2)) : slow.reply);
    await pull();
    await toEnd();
    expect(reads).toHaveLength(before + 1); // the next page waits for the first
    expect(screen.getByLabelText(/^Loading more /)).toBeTruthy();
    await slow.give(answer(3)); // what the first page holds by now
    expect(screen.getByText(/Synthetic post 3/)).toBeTruthy();
    expect(first()).toBeNull();
    expect(second()).toBeTruthy(); // it comes by itself: a list says only once that its end was reached
    expect(reads).toHaveLength(before + 2);
  });

  it('K10 brings the next page also when the refresh got no answer', async () => {
    await start(ok(answer(2)));
    let lose!: () => void;
    const slow = new Promise<{ status: number; body: unknown }>((_done, fail) => { lose = () => fail(new TypeError('Failed to fetch')); });
    reply = (path) => (pageOf(path) === 2 ? ok(answer(2)) : slow);
    await pull();
    await toEnd();
    await act(async () => { lose(); }); await settle();
    expect(screen.getByText('The last request failed. These rows were read before it.')).toBeTruthy();
    expect(first()).toBeTruthy();
    expect(second()).toBeTruthy();
  });

  it('K11 a filter chosen during a refresh hides the rows of the old one', async () => {
    await start(ok(answer(2)));
    const slow = late(), other = late();
    reply = () => slow.reply;
    await pull();
    reply = () => other.reply;
    await press(screen.getAllByRole('button').filter((each) => each.props.accessibilityState?.selected === false).at(-1));
    expect(first()).toBeNull();
    await slow.give(answer(1)); // the answer for the old filter
    expect(first()).toBeNull();
    await other.give(answer(3));
    expect(screen.getByText(/Synthetic post 3/)).toBeTruthy();
  });
});

it('K12 a post without words has a name on its buttons and in the question', async () => {
  reply = () => ok({ posts: [{ ...post(1), content: '' }], total: 1, page: 1, limit: 30 });
  await render(<PortavaPosts />); await settle();
  expect(screen.getByRole('button', { name: /^Edit\. Post without words, created .*2026/ })).toBeTruthy();
  await press(screen.getByText('Unpublish'));
  expect(asked().at(-1)![1]).toMatch(/^Unpublish this post\?\n\nPost without words, created .*2026/);
});

it('K8 the question before a post is taken down says which post', async () => {
  reply = () => ok({ posts: [{ ...post(1), content: LONG }], total: 1, page: 1, limit: 30 });
  await render(<PortavaPosts />); await settle();
  await press(screen.getByText('Unpublish'));
  const [title, message] = asked().at(-1)!;
  expect(title).toBe('Unpublish post');
  expect(message).toMatch(/^Unpublish this post\?\n\n"Morning at the river market/);
  expect(sent).toEqual([]);
  expect(screen.getByRole('button', { name: /^Unpublish\. .*Morning at the river market/ })).toBeTruthy();
});

const STATS = {
  generationsToday: 4, generationsWeek: 9, byType: {}, byStatus: { success: 9, failed: 0, blocked: 0, reused: 0, queued: 0, generating: 0 },
  avgAttemptsPerSuccess: 1, estimatedCostThisMonth: 1, billableCount: 9, costPerImage: 0.1, providerStatus: 'healthy',
  providerEnabled: true, eventHeadersEnabled: true, placeHeadersEnabled: true, queueDepth: 0, avgGenerationDurationMs: null, topStyles: [], regenerationRate: 0,
};
const visual = (n: number) => ({ id: `v${n}`, entity_type: 'event', entity_id: `entity-${n}`, purpose: 'header', provider: 'none', status: 'ready', created_at: at, final_prompt: `Synthetic prompt ${n}` });
const visuals = (action: Reply): typeof reply => (path, method) => (method !== 'GET' ? action : path.includes('stats') ? ok(STATS) : ok({ visuals: [visual(1), visual(2)], total: 2, page: 1 }));

it('K4 a refresh of the overview that failed says from when the figures are', async () => {
  reply = visuals(ok({}));
  await render(<AdminVisuals />); await settle();
  expect(screen.queryAllByRole('switch').length).toBeGreaterThan(0);
  expect(screen.queryByTestId('visuals-stats-old')).toBeNull();
  reply = () => 'lost';
  await pull();
  expect(screen.getByText(/^The last request failed\. These figures and switches are from .*\d.*\.$/)).toBeTruthy();
  expect(screen.queryAllByRole('switch').length).toBeGreaterThan(0);
  reply = visuals(ok({}));
  await press(screen.getByText('Try again'));
  expect(screen.queryByTestId('visuals-stats-old')).toBeNull();
});

it('K14 an older read of the overview puts no switch back', async () => {
  const off = { ...STATS, providerEnabled: false }; // turning one on asks nothing
  reply = (path) => ok(path.includes('stats') ? off : {});
  await render(<AdminVisuals />); await settle();
  const states = () => screen.getAllByRole('switch').map((each) => !!(each.props.value ?? each.props.accessibilityState?.checked));
  expect(states().filter((on) => !on)).toHaveLength(1);
  const slow = late();
  reply = (_path, method) => (method === 'GET' ? slow.reply : ok({}));
  await pull(); // read before the switch is turned
  await act(async () => { fireEvent(screen.getAllByRole('switch')[states().indexOf(false)]!, 'valueChange', true); }); await settle();
  expect(sent).toHaveLength(1);
  expect(states().every(Boolean)).toBe(true);
  await slow.give(off);
  expect(states().every(Boolean)).toBe(true);
});

describe('the sheet of a visual', () => {
  const start = async (action: Reply) => {
    reply = visuals(action);
    await render(<AdminVisuals />); await settle();
    await press(screen.getByText('Pending review'));
    await press(await screen.findByText('entity-1'));
    expect(screen.getByText('Visual detail')).toBeTruthy();
  };

  it.each([['Mark verified'], ['Regenerate'], ['Disable']])('K5 stays open after "%s" failed', async (label) => {
    await start({ status: 500, body: { error: 'db_error' } });
    await press(screen.getByText(label));
    expect(sent).toHaveLength(1);
    expect(asked()).toHaveLength(1);
    expect(screen.getByText('Visual detail')).toBeTruthy();
    expect(screen.getByText(label)).toBeEnabled();
  });

  it('K5 stays open after a deletion that failed', async () => {
    await start('lost');
    await press(screen.getByText('Delete'));
    await choose('Delete');
    expect(sent).toHaveLength(1);
    expect(screen.getByText('Visual detail')).toBeTruthy();
  });

  it('K5 CONTROL: closes after an action that worked', async () => {
    await start(ok({ visualId: 'v1', status: 'queued' }));
    await press(screen.getByText('Regenerate'));
    expect(asked().at(-1)![0]).toBe('Queued');
    expect(screen.queryByText('Visual detail')).toBeNull();
  });

  it('K13 reads the list again after an action, and says in the open sheet that no answer came', async () => {
    const lists = () => reads.filter((path) => path.includes('pending-review')).length;
    await start('lost');
    const before = lists();
    await press(screen.getByText('Mark verified'));
    expect(asked().at(-1)![0]).toBe('No reply yet');
    expect(screen.getByTestId('visual-unsure')).toBeTruthy();
    expect(lists()).toBe(before + 1);
    reply = (path, method) => (method !== 'GET' ? ok({ visual: { id: 'v1', status: 'ready' } }) : path.includes('stats') ? ok(STATS) : ok({ visuals: [visual(2)], total: 1, page: 1 }));
    await press(screen.getByText('Mark verified'));
    expect(screen.queryByText('Visual detail')).toBeNull();
    expect(screen.queryByText('entity-1')).toBeNull(); // it is not there any more
    await press(screen.getByText('entity-2'));
    expect(screen.queryByTestId('visual-unsure')).toBeNull();
  });

  it('K13 the next page waits for the list that is read again, and comes after it', async () => {
    const slow = late();
    await start(ok({}));
    reply = (path, method) => (method !== 'GET' ? ok({}) : path.includes('stats') ? ok(STATS) : pageOf(path) === 2 ? ok({ visuals: [visual(3)], total: 60, page: 2 }) : slow.reply);
    await press(screen.getByText('Mark verified'));
    // The total on screen is 2, so the end asks for nothing; the total of the new list decides.
    await slow.give({ visuals: [visual(2)], total: 60, page: 1 });
    expect(screen.queryByText('entity-1')).toBeNull();
    const again = late(), before = reads.length;
    reply = (path, method) => (method !== 'GET' ? ok({}) : pageOf(path) === 2 ? ok({ visuals: [visual(3)], total: 60, page: 2 }) : again.reply);
    await press(screen.getByText('entity-2'));
    await press(screen.getByText('Mark verified'));
    await toEnd();
    expect(reads).toHaveLength(before + 1);
    await again.give({ visuals: [visual(4)], total: 60, page: 1 });
    expect(screen.queryByText('entity-2')).toBeNull();
    expect(screen.getByText('entity-4')).toBeTruthy();
    expect(screen.getByText('entity-3')).toBeTruthy();
  });

  it('K13 CONTROL: an action that was refused reads nothing again', async () => {
    await start({ status: 500, body: { error: 'db_error' } });
    const before = reads.length;
    await press(screen.getByText('Mark verified'));
    expect(asked().at(-1)![0]).toBe('There was a problem');
    expect(screen.queryByTestId('visual-unsure')).toBeNull();
    expect(reads).toHaveLength(before);
  });

  it('K6 calls nothing queued when the server made nothing', async () => {
    await start(ok({ status: 'no_reference_fallback', entityType: 'place' }));
    await press(screen.getByText('Regenerate'));
    expect(asked().at(-1)!.slice(0, 2)).toEqual(['Nothing was queued', 'No new picture is made of a real place without reference pictures.']);
    expect(screen.getByText('Visual detail')).toBeTruthy();
  });

  it('K7 folds an opened prompt again for the next visual', async () => {
    await start(ok({}));
    await press(screen.getByLabelText('Show the prompt snapshot'));
    expect(screen.getByText('Synthetic prompt 1')).toBeTruthy();
    await press(screen.getAllByLabelText(/close/i)[0]);
    await press(screen.getByText('entity-2'));
    expect(screen.getByLabelText('Show the prompt snapshot')).toBeTruthy();
    expect(screen.queryByText(/^Synthetic prompt/)).toBeNull();
  });
});

describe('K9 the sheet of a decision', () => {
  const HIDES = /^Escalate hides the gem, the same as Reject/;
  const list = (item: unknown) => ok({ items: [item], pagination: { page: 1, limit: 50, total: 1, hasMore: false } });
  it('says that Escalate hides a pending gem', async () => {
    reply = (path) => list(!path.includes('gems') ? { id: 'm1', post_id: 'synthetic-post-1', media_type: 'image', processing_status: 'failed', thumbnail_url: null, created_at: at } : { id: 'gem-1', name: 'Synthetic gem', city: 'Otaru', category: 'nature', description: null, image_url: null, status: 'pending', created_at: at });
    await render(<AdminMedia />); await settle();
    await press(screen.getByText('Gems'));
    await press(await screen.findByText('Synthetic gem'));
    expect(screen.getByText(HIDES)).toBeTruthy();
    expect(screen.getByText('Escalate')).toBeTruthy();
  });

  it('CONTROL: does not say it of a post, but says who sees the post after it', async () => {
    reply = () => list({ id: 'm1', post_id: 'synthetic-post-1', media_type: 'image', processing_status: 'failed', thumbnail_url: null, created_at: at });
    await render(<AdminMedia />); await settle();
    await press(await screen.findByText('synthetic-post-1'));
    expect(screen.getByText('Escalate')).toBeTruthy();
    expect(screen.queryByText(HIDES)).toBeNull();
    expect(screen.getByText(/^After Escalate only the author sees the post, until somebody decides about it\./)).toBeTruthy();
  });
});
