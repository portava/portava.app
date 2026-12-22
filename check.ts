import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { provesObjectMissing, removeObjects } from './objectRemoval.js';
import { keyInAddress } from './purgePaths.js';

const status = JSON.parse(readFileSync('status.json', 'utf8'));
const url: string = status.API_URL, service: string = status.SERVICE_ROLE_KEY ?? status.SECRET_KEY, anon: string = status.ANON_KEY ?? status.PUBLISHABLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('not a local server');
const make = (key: string) => createClient(url, key, { auth: { persistSession: false } });
const sc = make(service), visitor = make(anon), broken = make('broken'), member = make(anon), newer = make(status.SECRET_KEY ?? service);
const say = (what: string, value: unknown) => console.log(`${what.padEnd(52)} ${JSON.stringify(value)}`);
let wrong = 0;
const expect = (what: string, found: unknown, wanted: unknown) => { const ok = JSON.stringify(found) === JSON.stringify(wanted); if (!ok) wrong += 1; say(`${ok ? 'ok   ' : 'WRONG'} ${what}`, found); };

const made = await sc.auth.admin.createUser({ email: 'synthetic@example.invalid', password: 'synthetic-only-here', email_confirm: true });
if (made.error) throw made.error;
const signed = await member.auth.signInWithPassword({ email: 'synthetic@example.invalid', password: 'synthetic-only-here' });
if (signed.error) throw signed.error;
const own = made.data.user.id;

for (const open of [false, true]) {
  const bucket = open ? 'synthetic-public' : 'synthetic-private', tell = open ? 'public bucket' : 'private bucket';
  const created = await sc.storage.createBucket(bucket, { public: open }); if (created.error) throw created.error;
  const names = [`${own}/own.txt`, 'other/kept.txt', 'other/gone.txt', 'other/semi;colon.txt', 'other/question?mark.txt', 'other/hash#mark.txt', 'other/100%25.txt'];
  for (const name of names) {
    const reply = await fetch(`${url}/storage/v1/object/${bucket}/${keyInAddress(name)}`, { method: 'POST', body: 'synthetic', headers: { authorization: `Bearer ${service}`, apikey: service, 'content-type': 'text/plain' } });
    say(`${tell}: upload ${name.replace(own, '<member>')}`, reply.status);
  }
  for (const [who, client] of [['service', sc], ['newer secret key', newer], ['visitor', visitor], ['member', member], ['broken key', broken]] as const) {
    const looked = await client.storage.getBucket(bucket); say(`${tell}, ${who}: getBucket`, looked.error ? { status: (looked.error as any).status, statusCode: (looked.error as any).statusCode, message: looked.error.message } : { id: looked.data.id });
    const trusted = who === 'service' || who === 'newer secret key';
    for (const [what, name, there] of [['a stored file', 'other/kept.txt', true], ['a name never stored', 'other/never.txt', false]] as const) {
      const { data, error } = await client.storage.from(bucket).info(name);
      expect(`${tell}, ${who}: ${what} proven missing`, await provesObjectMissing(client, bucket, error), trusted && !there);
      if (trusted === there) expect(`${tell}, ${who}: ${what} found`, !!data, there);
    }
  }
  expect(`${tell}: member sees the own file`, !!(await member.storage.from(bucket).info(`${own}/own.txt`)).data, true);
  expect(`${tell}: a bucket that does not exist`, await provesObjectMissing(sc, 'no-such-bucket', (await sc.storage.from('no-such-bucket').info('a.txt')).error), false);
  expect(`${tell}: member removes somebody else's file`, await removeObjects(member, bucket, ['other/kept.txt']), { removed: 0, inDoubt: ['other/kept.txt'], refused: null });
  expect(`${tell}: visitor removes a file`, await removeObjects(visitor, bucket, ['other/kept.txt']), { removed: 0, inDoubt: ['other/kept.txt'], refused: null });
  expect(`${tell}: service removes one stored and one unknown`, await removeObjects(sc, bucket, ['other/gone.txt', 'other/never.txt']), { removed: 1, inDoubt: [], refused: null });
  expect(`${tell}: service removes the same again`, await removeObjects(sc, bucket, ['other/gone.txt', 'other/never.txt']), { removed: 0, inDoubt: [], refused: null });
  for (const name of names.slice(3)) {
    const before = await sc.storage.from(bucket).info(keyInAddress(name)), out = await removeObjects(sc, bucket, [name]);
    say(`${tell}: ${name} found, removed, in doubt`, [!!before.data, out.removed, out.inDoubt.length]);
  }
  expect(`${tell}: left at the end`, (await sc.storage.from(bucket).list('other')).data?.map(file => file.name), ['kept.txt']);
}
console.log(wrong === 0 ? 'EVERY EXPECTATION HELD' : `${wrong} EXPECTATIONS DID NOT HOLD`);
process.exitCode = wrong === 0 ? 0 : 1;
