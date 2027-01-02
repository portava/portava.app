/**
 * A stored stamp is drawn after the page is opened again, and a stamp whose
 * answer was lost is drawn as the server has it.
 *
 * Six pages passed "0, not stamped" as fixed values, so each stamp looked lost
 * once the page was opened again; and every failure went back to "not stamped",
 * also where the server had stored the stamp. The real request code runs here
 * against a small server that keeps stamps and can lose its answer.
 *
 * Run: npx jest src/hooks/__tests__/useStamp.storedState
 */
import React from 'react';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
// NOTE: intentional stub — the token is injected below; the native Supabase client must not start.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
import { _setTestAuthToken } from '../../services/stamps.ts';
import { StampButton } from '../../components/stamps/StampButton.tsx';
import { useStamp } from '../useStamp.ts';

const mine = new Set<string>();
let others = 0;
let lose: 'nothing' | 'the answer' | 'the request' | 'everything' = 'nothing';
let writeStatus = 200, readStatus = 200;
let reading: Promise<void> | null = null;
/** Reads of one item that are answered late, by address. */
const late = new Map<string, Promise<void>>();
const asked: string[] = [];
let said: jest.SpyInstance;
const realFetch = globalThis.fetch;

const state = (key: string) => ({ stampCount: others + (mine.has(key) ? 1 : 0), isStamped: mine.has(key) });
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body }) as unknown as Response;

beforeEach(() => {
  mine.clear(); late.clear(); others = 0; lose = 'nothing'; writeStatus = 200; readStatus = 200; reading = null; asked.length = 0;
  _setTestAuthToken('token');
  said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = String(url).replace(/^.*\/api\/stamps/, '');
    asked.push(`${method} ${path}`);
    if (method === 'GET') {
      if (reading) await reading;
      await late.get(path);
      if (readStatus !== 200) return answer(readStatus, { message: 'no' });
      if (lose === 'everything') throw new Error('Network request failed');
      return answer(200, state(path.replace('/state/', '')));
    }
    const sent = method === 'POST' ? JSON.parse(String(init.body)) : null;
    const key = sent ? `${sent.entityType}/${sent.entityId}` : path.slice(1);
    if (writeStatus !== 200) return answer(writeStatus, { message: 'no' });
    if (lose === 'the request' || lose === 'everything') throw new Error('Network request failed');
    if (method === 'POST') mine.add(key); else mine.delete(key);
    if (lose === 'the answer') throw new Error('Network request failed');
    return answer(200, state(key));
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; _setTestAuthToken(null); said.mockRestore(); });

const button = () => screen.getByRole('button');
const shown = () => [button().props.accessibilityLabel, button().props.accessibilityState.selected, button().props.accessibilityValue.text];
const mark = () => screen.queryAllByText('—').length; // a number: a failed comparison of elements cannot be reported
const page = () => render(<StampButton entityType="event" entityId="e1" />);

describe('a page that carries no stamp state', () => {
  it('stamps, and shows the stamp when it is opened again', async () => {
    others = 2;
    const first = await page();
    await waitFor(() => expect(shown()).toEqual(['Stamp', false, '2']));
    await act(async () => { fireEvent.press(button()); });
    expect(shown()).toEqual(['Remove stamp', true, '3']);
    await first.unmount();
    await page();
    await waitFor(() => expect(shown()).toEqual(['Remove stamp', true, '3']));
  });

  it('draws no count while it reads, and the unread mark when it cannot', async () => {
    let done!: () => void;
    reading = new Promise((r) => { done = r; });
    lose = 'everything';
    await page();
    expect([shown(), mark()]).toEqual([['Stamp', false, ''], 0]);
    await act(async () => { done(); });
    await waitFor(() => expect(mark()).toBe(1));
    expect(shown()).toEqual(['Stamp', false, 'Count unavailable']);
  });

  it('a read that a press has overtaken does not take the stamp away again', async () => {
    let done!: () => void;
    reading = new Promise((r) => { done = r; });
    const { result } = await renderHook(() => useStamp({ entityType: 'event', entityId: 'e1' }));
    await act(async () => { await result.current.toggle(); });
    expect([result.current.isStamped, result.current.count]).toEqual([true, 1]);
    mine.clear(); // what the older read would say
    await act(async () => { done(); });
    expect([result.current.isStamped, result.current.count, result.current.countHidden]).toEqual([true, 1, false]);
  });

  it('does not put the answer for one item on the next', async () => {
    let done!: () => void;
    late.set('/state/event/e1', new Promise((r) => { done = r; }));
    mine.add('event/e1');
    const { result, rerender } = await renderHook<ReturnType<typeof useStamp>, { id: string }>(({ id }) => useStamp({ entityType: 'event', entityId: id }), { initialProps: { id: 'e1' } });
    await rerender({ id: 'e2' });
    await waitFor(() => expect(result.current.countHidden).toBe(false));
    await act(async () => { done(); }); // the answer for the first item arrives last
    expect([result.current.isStamped, result.current.count]).toEqual([false, 0]);
  });

  it.each([401, 403, 404])('an item whose state is refused (%s) draws nothing beside the button, also after a refused press', async (status) => {
    readStatus = status;
    await page();
    await waitFor(() => expect(asked).toEqual(['GET /state/event/e1']));
    await act(async () => {});
    expect([shown(), mark()]).toEqual([['Stamp', false, ''], 0]);
    writeStatus = 403;
    await act(async () => { fireEvent.press(button()); });
    expect([shown(), mark(), said.mock.calls.length]).toEqual([['Stamp', false, ''], 0, 1]);
  });

  it('a press that overtook the first read and was refused is followed by a new read', async () => {
    let done!: () => void;
    reading = new Promise((r) => { done = r; });
    mine.add('event/e1'); others = 4; writeStatus = 429;
    await page();
    await act(async () => { fireEvent.press(button()); });
    await act(async () => { done(); });
    await waitFor(() => expect(shown()).toEqual(['Remove stamp', true, '5']));
  });
});

it('a page that carries its stamp state, or draws another controller, asks nothing', async () => {
  const own = await render(<StampButton entityType="post" entityId="p1" initialCount={4} initialIsStamped />);
  expect(shown()).toEqual(['Remove stamp', true, '4']);
  await own.unmount();
  const controller = { count: 7, isStamped: false, isLoading: false, toggle: async () => ({ isStamped: false, count: 7 }) };
  await render(<StampButton entityType="memory" entityId="m1" controlledStamp={controller} />);
  expect(shown()).toEqual(['Stamp', false, '7']);
  expect(asked).toEqual([]);
});

describe('a lost answer', () => {
  const start = (stamped: boolean) => renderHook(() => useStamp({ entityType: 'post', entityId: 'p1', initialCount: stamped ? 1 : 0, initialIsStamped: stamped }));
  const press = async (stamped: boolean) => {
    if (stamped) mine.add('post/p1');
    const { result } = await start(stamped);
    await act(async () => { await result.current.toggle(); });
    return [result.current.isStamped, result.current.count, result.current.isLoading, said.mock.calls.map(([t]) => t)];
  };

  it.each([[false, true, 1], [true, false, 0]])('stamped before: %s — what the server stored is drawn, and nothing is said to have failed', async (was, now, count) => {
    lose = 'the answer';
    expect(await press(was)).toEqual([now, count, false, []]);
  });

  it.each([[false, 'Could not stamp this'], [true, 'Could not remove your stamp']])('stamped before: %s — a request that never arrived goes back and is said', async (was, title) => {
    lose = 'the request';
    expect(await press(was)).toEqual([was, was ? 1 : 0, false, [title]]);
  });

  it('goes back and is said where the state cannot be read either', async () => {
    lose = 'everything';
    expect(await press(false)).toEqual([false, 0, false, ['Could not stamp this']]);
  });

  it('a refusal is an answer: nothing is asked again; a server error is none', async () => {
    writeStatus = 403;
    expect(await press(false)).toEqual([false, 0, false, ['Could not stamp this']]);
    expect(asked).toEqual(['POST ']);
    writeStatus = 503; asked.length = 0;
    await press(false);
    expect(asked).toEqual(['POST ', 'GET /state/post/p1']);
  });
});

it('no page passes a made-up "not stamped" to a stamp button', () => {
  const root = join(__dirname, '../../..'), files: string[] = [], found: string[] = [];
  let buttons = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '__tests__') continue;
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith('.tsx')) files.push(join(dir, e.name));
    }
  };
  walk(join(root, 'src')); walk(join(root, 'app'));
  for (const file of files) {
    for (const [tag] of readFileSync(file, 'utf8').matchAll(/<StampButton\b[\s\S]*?\/>/g)) {
      buttons += 1;
      if (/initialIsStamped=\{false\}|initialCount=\{0\}/.test(tag)) found.push(file.slice(root.length + 1));
    }
  }
  expect(buttons).toBeGreaterThan(8);
  expect(found).toEqual([]);
});
