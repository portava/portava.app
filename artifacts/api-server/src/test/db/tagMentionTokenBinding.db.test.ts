import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteUser, exec, HAVE_DB, psql, scalar, seedUser } from './localDb.js';
import { makeTrailBridge } from './trailPostgrestBridge.js';
import { enrichSpans } from '../../lib/enrichSpans.js';
import { mentionTokenDigest } from '../../lib/mentionTokenDigest.js';

describe('4037 inline mention provenance', { skip: !HAVE_DB }, () => {
  let author: string, recipient: string, replacement: string;
  const source = randomUUID();
  const former = 'original_' + source.slice(0,8);
  const current = 'renamed_' + source.slice(0,8);
  before(() => {
    author = seedUser('tagger');
    recipient = seedUser('tagged');
    replacement = seedUser('tagother');
    exec(`UPDATE public.profiles SET handle='${former}', tag_permission='anyone' WHERE id='${recipient}'`);
  });
  after(() => {
    exec(`DELETE FROM public.tags WHERE source_id='${source}'`);
    for (const id of [author,recipient,replacement]) deleteUser(id);
  });

  it('binds the selected handle, rejects a stale write, and withholds a reassigned spelling at the real read boundary', async () => {
    const digest = mentionTokenDigest('post',source,recipient,former);
    const insert = (key: string, proof: string) => `INSERT INTO public.tags
      (source_type,source_id,tagger_id,tagged_user_id,status,mention_token_digest)
      VALUES ('post','${key}','${author}','${recipient}','approved','${proof}')`;
    exec(insert(source,digest));
    assert.equal(scalar(`SELECT mention_token_digest FROM public.tags WHERE source_id='${source}'`), digest);
    const content = `Compare @${former} with @independent`;
    const fetched = () => enrichSpans(makeTrailBridge().client,'post',[{ id:source,content }]);
    assert.equal((await fetched())[source]!.tags[0]?.matchToken,former);
    const previousRevision = scalar('SELECT revision FROM public.tag_display_revision WHERE singleton');
    exec(`UPDATE public.profiles SET handle='${current}' WHERE id='${recipient}';
          UPDATE public.profiles SET handle='${former}' WHERE id='${replacement}';`);
    assert.notEqual(scalar('SELECT revision FROM public.tag_display_revision WHERE singleton'), previousRevision);
    const another = randomUUID();
    const staleWrite = psql(insert(another,mentionTokenDigest('post',another,recipient,former)));
    assert.notEqual(staleWrite.status,0);
    assert.match(staleWrite.stderr,/no longer matches/);
    const reassigned = psql(`UPDATE public.tags SET mention_token_digest='${mentionTokenDigest('post',source,recipient,current)}'
       WHERE source_id='${source}'`);
    assert.notEqual(reassigned.status,0);
    assert.match(reassigned.stderr,/immutable/);
    exec(`UPDATE public.profiles SET tag_permission='nobody' WHERE id='${recipient}'`);
    const out = (await fetched())[source]!;
    assert.deepEqual(out.tags,[]);
    assert.equal(out.redactedContent,'Compare [mention] with @independent');
    assert.equal(scalar(`SELECT count(*) FROM public.tags WHERE source_id='${source}'`),'1');
  });
});
