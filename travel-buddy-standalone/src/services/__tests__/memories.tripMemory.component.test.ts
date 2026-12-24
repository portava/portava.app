/**
 * Memories created from trips — the client half of POST/GET /trips/:id/memory.
 *
 * WHAT WAS WRONG (lane highlights, 2026-10-03):
 *   - `createTripMemory` sent no §19 Idempotency-Key, the only Memory write in
 *     this module that did not, so a blind retry was a different command;
 *   - `getTripMemory` answered every failure as `{ok:false, message}`, so the
 *     trip screen could not tell "this trip has no Memory" (404) from "the
 *     read could not be performed" (503 / no network), and offered to CREATE a
 *     second Memory on an outage.
 *
 * Run with: pnpm test:component
 */

import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession, disposeObservedOwnerSession } from './observedOwnerSessionFixture.ts';
// NOTE: intentionally exhaustive — simulate the SDK only, keep the real owner observer.
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
jest.mock('../apiToken.ts', () => ({
  ...jest.requireActual('../apiToken.ts'), freshToken: async () => mockToken,
}));

import { createTripMemory, getTripMemory, _resetMemoryOperationIds } from '../memories.ts';

const viewer = '11111111-1111-4111-8111-111111111111';
const mid = '22222222-2222-4222-8222-222222222222';
let mockToken: string;
const access = () => ({ viewerId:viewer, signal:new AbortController().signal, isCurrent:()=>true });
beforeEach(() => {
  setDiscoveryViewerFromSession(viewer);
  seedObservedOwnerSession(viewer,'initial');
  mockToken = observedOwnerAccessToken(viewer,'initial');
});
afterEach(disposeObservedOwnerSession);
const TRIP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function captureFetch(reply: { ok: boolean; status: number; body: unknown } | Error) {
  const calls: Array<{ url: string; init: any }> = [];
  global.fetch = jest.fn(async (url: string, init: any) => {
    calls.push({ url, init });
    if (reply instanceof Error) throw reply;
    return { ok: reply.ok, status: reply.status, json: async () => reply.body };
  }) as unknown as typeof fetch;
  return calls;
}
const keyOf = (c: { init: any }): string | undefined => c.init?.headers?.['Idempotency-Key'];

describe('trip Memory client', () => {
  const realFetch = global.fetch;
  const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
  beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; _resetMemoryOperationIds(); });
  afterEach(() => { global.fetch = realFetch; process.env.EXPO_PUBLIC_API_BASE_URL = realBase; });

  it('create sends an Idempotency-Key, and a blind retry reuses it', async () => {
    const calls = captureFetch({ ok: false, status: 503, body: { error: 'degraded_unavailable', message: 'try again' } });
    const first = await createTripMemory(TRIP);
    const second = await createTripMemory(TRIP);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(`https://api.test/api/trips/${TRIP}/memory`);
    expect(typeof keyOf(calls[0])).toBe('string');
    expect(keyOf(calls[0])).toBe(keyOf(calls[1]));
    expect(first.ok === false && first.kind).toBe('degraded_unavailable');
    expect(second.ok === false && second.operationId).toBe(keyOf(calls[0]));
  });

  it('a create the server answers with the existing Memory says so', async () => {
    captureFetch({ ok: true, status: 200, body: { memory: { id: mid, ownerId:viewer, tripId:TRIP, state:'draft' }, taggedCount: 0, existing: true } });
    const r = await createTripMemory(TRIP);
    expect(r.ok).toBe(true);
    expect(r.ok && r.memory.id).toBe(mid);
    expect(r.ok && r.existing).toBe(true);
  });

  it('a create that never reached the server is network_unreachable, not a server refusal', async () => {
    captureFetch(new TypeError('Network request failed'));
    const r = await createTripMemory(TRIP);
    expect(r.ok === false && r.kind).toBe('network_unreachable');
  });

  it('read: a 404 is not_found — the one answer that means "no Memory for this trip"', async () => {
    captureFetch({ ok: false, status: 404, body: { error: 'not_found', message: 'Chuyến đi này chưa có kỷ niệm' } });
    const r = await getTripMemory(TRIP);
    expect(r.ok === false && r.kind).toBe('not_found');
    captureFetch({ ok: false, status: 404, body: { error: 'not_found', reason: 'trip_not_found', message: 'Không tìm thấy chuyến đi' } }); const gone = await getTripMemory(TRIP); expect(gone.ok === false && gone.kind).toBe('db_error');
  });

  it('read: a 503 and a dropped connection are NOT not_found', async () => {
    captureFetch({ ok: false, status: 503, body: { error: 'degraded_unavailable', message: 'Could not read the trip.' } });
    const outage = await getTripMemory(TRIP);
    expect(outage.ok === false && outage.kind).toBe('degraded_unavailable');
    expect(outage.ok === false && outage.message).toBe('Could not read the trip.');

    captureFetch(new TypeError('Network request failed'));
    const offline = await getTripMemory(TRIP);
    expect(offline.ok === false && offline.kind).toBe('network_unreachable');
  });
});

describe('Trip Memory read and create scope', () => {
  const originalFetch = global.fetch;
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; _resetMemoryOperationIds(); });
  afterEach(() => {
    global.fetch=originalFetch;
    if(base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL=base;
  });
  const item={id:mid, tripId:TRIP,ownerId:viewer,state:'draft'};
  it('cannot follow a wrong trip, retired record, bad ID or unverified owner', async () => {
    for(const changed of [{tripId:viewer},{id:'../new'},{state:'removed'},{ownerId:mid},{owner:{id:mid}},{state:'deleted'}]) {
      captureFetch({ok:true,status:200,body:{memory:{...item,...changed}}});
      expect((await getTripMemory(TRIP,access())).ok).toBe(false);
      expect((await createTripMemory(TRIP,undefined,access())).ok).toBe(false);
    }
  });
  it('accepts published crew material only for the expected trip and author', async () => {
    const memory={...item,state:'published',ownerId:mid};
    captureFetch({ok:true,status:200,body:{memory}});
    expect((await getTripMemory(TRIP,access(),mid)).ok).toBe(true);
    expect((await getTripMemory(TRIP,access(),viewer)).ok).toBe(false);
    expect((await createTripMemory(TRIP,undefined,access())).ok).toBe(false);
  });
  it('does not send on a retired visit or a different credential', async()=>{
    const calls=captureFetch({ok:true,status:200,body:{memory:item}});
    const closed={...access(),isCurrent:()=>false};
    expect((await getTripMemory(TRIP,closed)).ok).toBe(false);
    expect((await createTripMemory(TRIP,null,closed)).ok).toBe(false);
    mockToken=observedOwnerAccessToken(viewer,'next');
    expect((await createTripMemory(TRIP,null,access())).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it('reuses the operation for one viewer, never after another login', async()=>{
    const calls=captureFetch({ok:false,status:503,body:{error:'degraded_unavailable'}});
    await createTripMemory(TRIP,null,access()); await createTripMemory(TRIP,null,access());
    emitObservedAuthEvent('SIGNED_IN',observedOwnerSession(viewer,'next'));
    mockToken=observedOwnerAccessToken(viewer,'next');
    await createTripMemory(TRIP,null,access());
    expect(calls).toHaveLength(3);
    expect(keyOf(calls[0]!)).toBe(keyOf(calls[1]!));
    expect(keyOf(calls[1]!)).not.toBe(keyOf(calls[2]!));
    expect(calls[0]!.init.cache).toBe('no-store');
  });
  it('says why a Memory was refused, and "try again" only when that can help', async()=>{
    const why='A Memory of a trip can be made only when the trip is over, and not when it was cancelled or archived.';
    captureFetch({ok:false,status:403,body:{error:'forbidden',message:why}});
    expect(await createTripMemory(TRIP,null,access())).toMatchObject({ok:false,kind:'forbidden',message:why});
    for (const failure of [{status:403,body:{error:'forbidden'}},{status:503,body:{error:'degraded_unavailable',message:'internal words'}}]) {
      captureFetch({ok:false,...failure});
      expect(await createTripMemory(TRIP,null,access())).toMatchObject({ok:false,message:expect.stringMatching(/^Could not confirm this trip.s Memory\. Please try again\.$/)});
    }
  });
  it('requires the current owner response for a creation offer after a transfer', async()=>{
    const masked = {error:'not_found', message:'No memory for this trip'};
    captureFetch({ok:false,status:404,body:masked});
    expect(await getTripMemory(TRIP,access(),viewer)).toMatchObject({ok:false,kind:'db_error'});
    captureFetch({ok:false,status:404,body:{...masked,reason:'trip_memory_absent'}});
    expect(await getTripMemory(TRIP,access(),viewer)).toMatchObject({ok:false,kind:'not_found'});
  });
  it('does not turn an unrelated or malformed 404 into a create prompt', async()=>{
    for (const body of [{}, {error:'not_found',message:'Trip not found'}, {error:'forbidden'}]) {
      captureFetch({ok:false,status:404,body});
      const result=await getTripMemory(TRIP,access());
      expect(!result.ok && result.kind).not.toBe('not_found');
    }
  });
  it('tells a trip that is not there from a trip without a Memory, also where the server gives no reason yet', async()=>{
    captureFetch({ok:false,status:404,body:{error:'not_found',message:'Trip not found'}});
    expect(await getTripMemory(TRIP)).toMatchObject({ok:false,kind:'db_error'});
    captureFetch({ok:false,status:404,body:{error:'not_found',message:'No memory for this trip'}});
    expect(await getTripMemory(TRIP)).toMatchObject({ok:false,kind:'not_found'});
  });
});
