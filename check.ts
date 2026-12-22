import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { provesObjectMissing, removeObjects } from './objectRemoval.js';
import { keyInAddress } from './purgePaths.js';

const status = JSON.parse(readFileSync('status.json', 'utf8'));
const url: string = status.API_URL, service: string = status.SERVICE_ROLE_KEY ?? status.SECRET_KEY, anon: string = status.ANON_KEY ?? status.PUBLISHABLE_KEY;
console.log('fields', Object.keys(status).join(' '));
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('not a local server');
const make = (key: string) => createClient(url, key, { auth: { persistSession: false } });
const sc = make(service), visitor = make(anon), BUCKET = 'synthetic-files';
const say = (what: string, value: unknown) => console.log(`${what.padEnd(46)} ${JSON.stringify(value)}`);
const seen = ({ data, error }: any) => error
  ? { missing: provesObjectMissing(error), name: error.name, status: error.status, statusCode: error.statusCode, message: error.message }
  : { found: Array.isArray(data) ? data.map((o: any) => o.name) : data?.name ?? true };
const raw = async (path: string, key = service) => {
  const reply = await fetch(`${url}/storage/v1/${path}`, { headers: { authorization: `Bearer ${key}`, apikey: key } });
  return { http: reply.status, body: (await reply.text()).slice(0, 300) };
};

const made = await sc.storage.createBucket(BUCKET, { public: false });
if (made.error) throw made.error;
const NAMES = ['a/kept.txt', 'a/gone.txt', 'a/semi;colon.txt', 'a/sp ace.txt', 'a/question?mark.txt'];
for (const name of NAMES) {
  const reply = await fetch(`${url}/storage/v1/object/${BUCKET}/${keyInAddress(name)}`, { method: 'POST', body: 'synthetic',
    headers: { authorization: `Bearer ${service}`, apikey: service, 'content-type': 'text/plain' } });
  say(`upload ${name}`, reply.status);
}
const files = sc.storage.from(BUCKET);
say('stored', seen(await files.list('a')));
say('info, stored file', seen(await files.info('a/kept.txt')));
say('remove one stored and one unknown name', seen(await files.remove(['a/gone.txt', 'a/never.txt'])));
say('info, removed file', seen(await files.info('a/gone.txt')));
say('info, name never stored', seen(await files.info('a/never.txt')));
say('info, bucket that does not exist', seen(await sc.storage.from('no-such-bucket').info('a/kept.txt')));
say('info, stored file, visitor', seen(await visitor.storage.from(BUCKET).info('a/kept.txt')));
say('info, stored file, broken key', seen(await make('broken').storage.from(BUCKET).info('a/kept.txt')));
say('raw, removed file', await raw(`object/info/${BUCKET}/a/gone.txt`));
say('raw, bucket that does not exist', await raw('object/info/no-such-bucket/a/kept.txt'));
say('raw, stored file, visitor', await raw(`object/info/${BUCKET}/a/kept.txt`, anon));
say('removeObjects, two names that are gone', await removeObjects(sc, BUCKET, ['a/gone.txt', 'a/never.txt']));
for (const name of NAMES.slice(2)) {
  say(`info ${name}`, seen(await files.info(keyInAddress(name))));
  say(`removeObjects ${name}`, await removeObjects(sc, BUCKET, [name]));
}
say('left at the end', seen(await files.list('a')));
