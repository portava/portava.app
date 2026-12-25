/**
 * Sharing the file of a highlight, from the press to the share sheet. The servers here are real ones on this machine,
 * and the cache is a real folder, so what counts is what the servers were asked, what lies in the folder, and what the
 * share sheet was given. Only the share sheet and the phone's own functions are stand-ins.
 *
 * Run: node --import tsx/esm --test src/services/__tests__/highlightShare.test.ts
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import type { MediaKind } from '../../lib/media/mediaBytes.ts';
import { latin1, PICTURES, PLACE, u32, video } from '../../lib/media/__tests__/handMadeVideo.ts';
import { HIGHLIGHT_SHARE_TEXTS, NotShared, shareHighlight, type HighlightShareDevice, type HighlightShareProblem } from '../highlightShare.ts';

const PICTURE = Buffer.concat([latin1('\xff\xd8\xff\xe0'), Buffer.alloc(200_000, 'picture ')]);
const LOGIN = { Authorization: 'Bearer the-login' };
type Answer = (request: IncomingMessage, response: ServerResponse) => void;

let ours: Server, foreign: Server;
let answers: Answer[];
let asked: Array<{ path: string; login: string | undefined; ended: Promise<void> }>;
let elsewhere: Array<string | undefined>;
let cache: string;
let sheets: Array<{ name: string; mimeType: string; content: Buffer }>;
let sources: boolean[];
let saved: number;
let device: HighlightShareDevice;
const address = (server: Server, path = '/api/media/file/post-media/u/p.jpg') => `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
const left = () => readdirSync(cache);
const send = (status: number, type: string, body: Buffer | string): Answer => (_request, response) => {
  response.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) }).end(body);
};
const file = send(200, 'image/jpeg', PICTURE);
const refusal = (status: number) => send(status, 'application/json', '{"error":"forbidden","message":"Not authorized for this media"}');

before(async () => {
  ours = createServer((request, response) => {
    asked.push({ path: request.url!, login: request.headers.authorization, ended: new Promise((resolve) => response.on('close', () => resolve())) });
    (answers.shift() ?? refusal(500))(request, response);
  });
  foreign = createServer((request, response) => { elsewhere.push(request.headers.authorization); file(request, response); });
  for (const server of [ours, foreign]) await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
});
after(() => { for (const server of [ours, foreign]) { server.closeAllConnections(); server.close(); } });

beforeEach(() => {
  answers = []; asked = []; elsewhere = []; sheets = []; sources = []; saved = 0;
  cache = mkdtempSync(join(tmpdir(), 'highlight-share-'));
  device = {
    ready: async () => {},
    source: async (_mediaUrl, again) => { sources.push(again); return { uri: address(ours), headers: LOGIN }; },
    fetch: (uri, init) => fetch(uri, init),
    async save(bytes: Uint8Array, kind: MediaKind) {
      const folder = join(cache, `share-${saved++}`), name = `highlight.${kind.ending}`;
      mkdirSync(folder);
      writeFileSync(join(folder, name), bytes);
      return {
        open: async () => { sheets.push({ name, mimeType: kind.mimeType, content: readFileSync(join(folder, name)) }); return 'closed'; },
        remove: async () => { rmSync(folder, { recursive: true }); },
      };
    },
    inFront: async () => {},
    sweep: async () => {},
  };
});
afterEach(() => { rmSync(cache, { recursive: true, force: true }); });

function press(mediaType = 'image/jpeg', limitMs = 5000) {
  const stop = new AbortController();
  const told: string[] = [];
  const result = shareHighlight({ mediaUrl: 'post-media/u/p.jpg', mediaType }, { signal: stop.signal, onSheet: () => { told.push(`sheet, ${sheets.length} open`); } }, device, limitMs);
  return { stop: () => stop.abort(), told, result };
}
/** Nothing was shared, nothing is left, and the reason is this one. */
async function fails(problem: HighlightShareProblem, run = press()) {
  assert.deepEqual(await run.result, { state: 'failed', problem });
  assert.deepEqual([sheets, run.told, left()], [[], [], []]);
  assert.ok(HIGHLIGHT_SHARE_TEXTS[problem].title);
}

describe('the file', () => {
  it('goes to the share sheet whole, with the login sent to our server only, and stays for the app that reads it', async () => {
    answers = [file];
    const run = press();
    assert.deepEqual(await run.result, { state: 'closed' });
    assert.deepEqual(sheets.map(({ name, mimeType }) => [name, mimeType]), [['highlight.jpg', 'image/jpeg']]);
    assert.ok(sheets[0].content.equals(PICTURE));
    assert.deepEqual(asked.map(({ path, login }) => [path, login]), [['/api/media/file/post-media/u/p.jpg', 'Bearer the-login']]);
    assert.deepEqual(run.told, ['sheet, 0 open']); // told before it opens
    assert.deepEqual(left(), ['share-0']);
  });

  for (const [stored, declared, content, expected] of [
    ['image', 'image/png', Buffer.concat([latin1('\x89PNG\r\n\x1a\n'), Buffer.alloc(30)]), ['highlight.png', 'image/png']],
    ['video', 'application/octet-stream', video().file, ['highlight.mp4', 'video/mp4']],
    ['image/jpeg', 'image/jpeg', video({ brand: 'qt  ' }).file, ['highlight.mov', 'video/quicktime']],
  ] as const) {
    it(`gets its type from its bytes: "${stored}" and "${declared}" are ${expected[1]}`, async () => {
      answers = [send(200, declared, content)];
      assert.deepEqual(await press(stored).result, { state: 'closed' });
      assert.deepEqual(sheets.map(({ name, mimeType }) => [name, mimeType]), [expected]);
    });
  }

  const large = Buffer.concat([latin1('\xff\xd8\xff\xe0'), randomBytes(3_500_000)]);
  for (const [name, answer] of [
    ['does not say how large it is', (_request, response) => { response.writeHead(200, { 'transfer-encoding': 'chunked' }).end(large); }],
    ['packs it, and says how large that is', (_request, response) => { const packed = gzipSync(large); response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': packed.length }).end(packed); }],
  ] as Array<[string, Answer]>) {
    it(`is whole when the server ${name}`, async () => {
      answers = [answer];
      assert.deepEqual(await press().result, { state: 'closed' });
      assert.ok(sheets[0].content.equals(large));
    });
  }

  it('of a video does not say where it was recorded', async () => {
    const { file: recording } = video({ movie: [Buffer.concat([u32(8 + PLACE.length), latin1('gps '), latin1(PLACE)])] });
    assert.ok(recording.includes(PLACE));
    answers = [send(200, 'video/mp4', recording)];
    assert.deepEqual(await press('video/mp4').result, { state: 'closed' });
    assert.ok(!sheets[0].content.includes('48.8577'));
    assert.ok(sheets[0].content.includes(PICTURES[0]) && sheets[0].content.length === recording.length);
  });

  it('of a video that cannot be cleaned is not shared', async () => {
    answers = [send(200, 'video/webm', latin1('\x1aE\xdf\xa3 webm LOCATION +48.8577+002.2950/'))];
    await fails('location', press('video/webm'));
  });
});

describe('an address that was refused', () => {
  for (const status of [400, 401, 403, 410]) {
    it(`with ${status} is asked for anew, once`, async () => {
      answers = [refusal(status), file];
      assert.deepEqual(await press().result, { state: 'closed' });
      assert.deepEqual([sources, asked.length, sheets.length], [[false, true], 2, 1]);
    });
    it(`with ${status} twice is given up`, async () => {
      answers = [refusal(status), refusal(status), file];
      await fails('gone');
      assert.equal(asked.length, 2);
    });
  }
  it('does not leave the refusal open that came first', async () => {
    answers = [(_request, response) => { response.writeHead(403).write('a page without an end'); }, file];
    assert.deepEqual(await press().result, { state: 'closed' });
    assert.equal(await Promise.race([asked[0].ended.then(() => 'ended'), pause(1000, 'open')]), 'ended');
  });
  it('is not tried again when the server gives no new one', async () => {
    answers = [refusal(403), file];
    const source = device.source;
    device.source = async (mediaUrl, again) => { if (again) throw new NotShared('gone'); return source(mediaUrl, again); };
    await fails('gone');
    assert.equal(asked.length, 1);
  });
});

describe('an answer that is not the file', () => {
  const wrong: Array<[string, Answer, HighlightShareProblem]> = [
    ['a missing file', send(404, 'text/plain', 'Not Found'), 'gone'],
    ['a server in trouble', send(502, 'text/plain', 'Bad Gateway'), 'unusable'],
    ['too many requests', refusal(429), 'unusable'],
    ['an error that is sent as a success', send(200, 'application/json', '{"error":"forbidden","message":"Not authorized for this media"}'), 'unusable'],
    ['the page of a hotel network', send(200, 'image/jpeg', '<!DOCTYPE html><html><body>Please sign in</body></html>'), 'unusable'],
    ['nothing at all', send(200, 'image/jpeg', ''), 'unusable'],
    ['a part of the file', send(206, 'image/jpeg', PICTURE), 'unusable'],
    ['a success without content', (_request, response) => { response.writeHead(204).end(); }, 'unusable'],
    ['a file that is too large, by its own word', (_request, response) => { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 200_000_000 }).write(PICTURE); }, 'unusable'],
    ['a connection that breaks off', (_request, response) => { response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': PICTURE.length }); response.write(PICTURE.subarray(0, 90_000), () => response.destroy()); }, 'offline'],
    ['no answer', (request) => { request.socket.destroy(); }, 'offline'],
  ];
  for (const [name, answer, problem] of wrong) {
    it(`${name}: nothing is shared, nothing is left, and it is not tried again`, async () => {
      answers = [answer, file];
      await fails(problem);
      assert.equal(asked.length, 1);
      await asked[0].ended; // the rest need not come any more
    });
  }

  it('Android can report a broken connection as the end: a short file is not shared', async () => {
    device.fetch = async () => new Response(PICTURE.subarray(0, 90_000), { headers: { 'content-length': String(PICTURE.length) } });
    await fails('offline');
  });

  it('a file without an end is not read for ever', async () => {
    let parts = 0, stopped = false;
    const part = new Uint8Array(8 * 1024 * 1024);
    device.fetch = async (_uri, { signal }) => {
      signal!.addEventListener('abort', () => { stopped = true; });
      return new Response(new ReadableStream({ pull(controller) { parts++; controller.enqueue(part); } }, { highWaterMark: 0 }));
    };
    await fails('unusable');
    assert.deepEqual([parts, stopped], [13, true]); // 12 of them make 96 MB
  });
});

describe('the login', () => {
  const moved: Answer = (_request, response) => { response.writeHead(302, { location: address(foreign, '/generic.jpg') }).end(); };
  it('never follows a redirect', async () => {
    answers = [moved];
    await fails('offline');
    assert.deepEqual(elsewhere, []);
  });
  it('is not needed for a file on another host, which may redirect', async () => {
    device.source = async () => ({ uri: address(ours, '/public.jpg') });
    answers = [moved];
    assert.deepEqual(await press().result, { state: 'closed' });
    assert.deepEqual([asked[0].login, elsewhere], [undefined, [undefined]]);
  });
  it('an answer from elsewhere is refused, also when a redirect was followed after all', async () => {
    device.fetch = async () => Object.defineProperties(new Response(PICTURE), { redirected: { value: true }, url: { value: address(foreign) } });
    await fails('unusable');
  });
});

describe('time and changes of mind', () => {
  const slow: Answer = (_request, response) => { response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': PICTURE.length }).write(PICTURE.subarray(0, 50_000)); };
  const silent: Answer = () => {};
  const never = () => new Promise<never>(() => {});

  for (const [name, hang] of [
    ['no answer', () => { answers = [silent]; }], ['a file that stops coming', () => { answers = [slow]; }],
    ['no address', () => { device.source = never; }], ['a fetch that ignores its signal', () => { device.fetch = never; }],
    ['an app that does not come back', () => { answers = [file]; device.inFront = never; }],
  ] as const) {
    it(`${name}: after the time limit nothing is shared and nothing is left`, async () => {
      hang();
      const started = Date.now();
      await fails('too_slow', press('image/jpeg', 200));
      assert.ok(Date.now() - started < 2000);
    });
  }
  it('the server is told to stop when the time is up', async () => {
    answers = [slow];
    await fails('too_slow', press('image/jpeg', 200));
    await asked[0].ended;
  });

  for (const [name, hold] of [
    ['while the address is asked for', () => { device.source = never; }], ['before the answer', () => { answers = [silent]; }],
    ['in the middle of the file', () => { answers = [slow]; }], ['while the app is not in front', () => { answers = [file]; device.inFront = never; }],
  ] as const) {
    it(`stopped ${name}: no share sheet, nothing left, and nobody is told`, async () => {
      hold();
      const run = press();
      await pause(100);
      run.stop();
      assert.deepEqual(await run.result, { state: 'cancelled' });
      await pause(20);
      assert.deepEqual([sheets, run.told, left()], [[], [], []]);
      if (asked.length) await asked[0].ended;
    });
  }

  for (const ends of ['stopped', 'too_slow'] as const) {
    it(`a file that is still being written goes as soon as it is there (${ends})`, async () => {
      answers = [file];
      const save = device.save;
      let finish!: () => void;
      device.save = async (bytes, kind) => { await new Promise<void>((resolve) => { finish = resolve; }); return save(bytes, kind); };
      const run = press('image/jpeg', ends === 'too_slow' ? 200 : 5000);
      while (!finish) await pause(10);
      if (ends === 'stopped') run.stop();
      assert.equal((await run.result).state, ends === 'stopped' ? 'cancelled' : 'failed');
      finish();
      await pause(20);
      assert.deepEqual([saved, sheets, run.told, left()], [1, [], [], []]);
    });
  }

  it('once it is stopped no sheet opens any more, however short before', async () => {
    const inTime: number[] = [];
    for (let steps = 0; steps < 20; steps++) {
      sheets = [];
      answers = [file];
      const run = press();
      let openAtStop = -1;
      device.inFront = async () => {
        const step = (left: number): void => { if (left) queueMicrotask(() => step(left - 1)); else { openAtStop = sheets.length; run.stop(); } };
        step(steps);
      };
      const { state } = await run.result;
      await pause(5);
      assert.equal(sheets.length, openAtStop, `${steps} steps`);
      assert.equal(state, openAtStop ? 'closed' : 'cancelled');
      if (!openAtStop) inTime.push(steps);
    }
    assert.ok(inTime.length > 0 && inTime.length < 20); // CONTROL: before and after the sheet
  });
});

describe('the share sheet', () => {
  const opens = (open: () => Promise<'closed' | 'press_again'>) => {
    const save = device.save;
    device.save = async (bytes, kind) => ({ ...await save(bytes, kind), open });
  };
  it('that does not open takes its file with it', async () => {
    answers = [file];
    opens(async () => { throw new Error('Another share request is being processed now.'); });
    const run = press();
    assert.deepEqual(await run.result, { state: 'failed', problem: 'sheet' });
    assert.deepEqual(left(), []);
  });
  it('that wants a new press gets the file that is already there, and is not asked a third time', async () => {
    answers = [file];
    const how = ['press_again', 'closed'] as Array<'closed' | 'press_again'>;
    opens(async () => how.shift()!);
    const first = await press().result;
    assert.ok(first.state === 'press_again');
    assert.deepEqual(await first.open(), { state: 'closed' });
    answers = [file]; how.push('press_again', 'press_again');
    const second = await press().result;
    assert.ok(second.state === 'press_again');
    assert.deepEqual(await second.open(), { state: 'failed', problem: 'browser' });
    assert.equal(asked.length, 2);
  });
  it('is not even prepared where nothing can be shared', async () => {
    device.ready = async () => { throw new NotShared('no_sharing'); };
    await fails('no_sharing');
    assert.deepEqual([sources, asked], [[], []]);
  });
});
