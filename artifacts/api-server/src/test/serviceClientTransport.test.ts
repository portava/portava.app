/** A time limit that a job brings for its own calls (lib/boundedServiceFetch.ts) has to count,
 * and it may count for nobody else. The service client is built once and shared, so a caller
 * with a transport of its own must neither be given the shared client nor leave its own behind
 * as the shared one (lib/supabase.ts). The network has a stand-in in every case, so nothing
 * here leaves this process, whatever address the server is given. */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getServiceClient, isPostgrestBackedClient, isServiceClientReady, _setTestServiceClient } from '../lib/supabase.js';
import { isHotPathCacheableClient } from '../lib/hotPathCache.js';
import { boundedServiceFetch } from '../lib/boundedServiceFetch.js';
import { originalLayoverAuditClient } from '../lib/layoverServiceAudit.js';

/** Answers every call with an empty list, after `ms`, and writes down who sent it. */
const slow = (ms: number, sent: string[], name: string): typeof fetch => async () => {
  sent.push(name);
  await new Promise(done => setTimeout(done, ms));
  return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
};
/** A call that the client sends once. It repeats a read that fails, which would blur the times. */
const read = async (client: any) => { const { data, error } = await client.rpc('synthetic_question'); return error ? String(error.message) : data; };

describe('a caller with a transport of its own', { skip: isServiceClientReady ? false : 'the test script gives the server a synthetic address and key' }, () => {
  const ordinary = globalThis.fetch; let sent: string[];
  beforeEach(() => { sent = []; globalThis.fetch = slow(0, sent, 'shared'); _setTestServiceClient(null); });
  afterEach(() => { globalThis.fetch = ordinary; _setTestServiceClient(null); });

  it('has its time limit, although the shared client is there already', async () => {
    assert.deepEqual(await read(getServiceClient()), []);
    const started = Date.now(), answer = await read(getServiceClient(boundedServiceFetch(10_000, 50, slow(5_000, sent, 'job'))));
    assert.match(String(answer), /service_operation_deadline/, 'the call ends with the limit of the job');
    assert.ok(Date.now() - started < 4_000, 'and not with the answer');
    assert.ok(sent.includes('job'), 'it went through the transport of the job');
  });

  it('leaves the shared client as it was, also when it comes first', async () => {
    const own = getServiceClient(boundedServiceFetch(1, 1, slow(0, sent, 'job')));
    await new Promise(done => setTimeout(done, 20));
    assert.match(String(await read(own)), /service_operation_deadline/, 'its own time is over');
    const shared = getServiceClient();
    assert.deepEqual(await read(shared), [], 'everybody else is answered');
    assert.equal(sent.includes('job'), false);
    assert.equal(originalLayoverAuditClient(getServiceClient()), originalLayoverAuditClient(shared), 'and shares one client');
  });

  it('is known as a real client, and its answers are not remembered for others', () => {
    const own = getServiceClient(boundedServiceFetch()), shared = getServiceClient();
    assert.equal(isPostgrestBackedClient(own), true, 'a missing embed is no answer there either (lib/accountStateGate.ts)');
    assert.equal(isHotPathCacheableClient(own), false);
    assert.equal(isPostgrestBackedClient(shared) && isHotPathCacheableClient(shared), true);
  });
});
