// Synthetic capability probe, separate from frozen journey execution.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { bookingOwnerWorld } from '../../../../artifacts/api-server/src/test/db/bookingOwnerWorld.ts';
import { scalar } from '../../../../artifacts/api-server/src/test/db/localDb.ts';

assert.equal(process.env.LOCAL_DB_URL, 'postgresql://postgres@127.0.0.1:54329/portava_local');
assert.match(process.env.PORTAVA_TEST_CLUSTER_ID ?? '', /^\d+$/);
assert.equal(scalar('SELECT system_identifier FROM pg_control_system()'), process.env.PORTAVA_TEST_CLUSTER_ID);
const world = await bookingOwnerWorld('cardprobe');
const evidence = { revision:process.env.GITHUB_SHA, cases:[] };
try {
  const service = await world.session();
  const { rpc } = service;
  const { all } = world.root;
  await all(`INSERT INTO public.feature_flags(flag,enabled) VALUES
    ('roam_activity_enabled',true),('roam_public_live_plans_enabled',true),
    ('shared_moments_enabled',true),('external_places_enabled',true),
    ('live_places_enabled',true),('place_days_enabled',true)
    ON CONFLICT(flag) DO UPDATE SET enabled=true`);
  async function person() {
    const id = randomUUID();
    const handle = 'probe_' + id.slice(0,8);
    await all('INSERT INTO auth.users(id,email) VALUES ($1,$2)',[id,id+'@example.invalid']);
    await all(`INSERT INTO public.profiles(id,handle,name,is_private) VALUES ($1,$2,'Probe',false)
      ON CONFLICT(id) DO UPDATE SET handle=excluded.handle,is_private=false`,[id,handle]);
    return {id,handle};
  }
  const host = await person(), cohost = await person(), guest = await person(), other = await person();
  assert.equal(await world.root.one("SELECT has_function_privilege('authenticated','public.roam_upcoming_panel(uuid,text,integer,uuid)','EXECUTE')"), false);
  const at = minutes => new Date(Date.now()+minutes*60_000).toISOString();
  for (const started of [true,false]) {
    const place = randomUUID(), post = randomUUID(), outing = randomUUID();
    await all("INSERT INTO public.places(id,name,normalized_name,city,status) VALUES ($1,'Park',$2,'Probe City','active')",[place,'park '+place]);
    await all('INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)',[post,host.id,place]);
    const terms = {meeting:'Gate',activity:'Walk',zone:'UTC',capacity:4,cohosts:[],holdSeconds:360,
      reconfirmSeconds:600,waitlistEnabled:true,allowLate:true,startsAt:at(started ? -10 : 60),
      endsAt:at(120),requestUntil:at(40),decisionUntil:at(50),meetUntil:at(80)};
    const published = await rpc('roam_publish_plan',{actor:host.id,outing,post_key:post,place_key:place,terms});
    assert.equal(published.outcome,'published');
    const invite = {id:randomUUID(),checkpoint:1};
    const invited = await rpc('roam_host_invites',{actor:host.id,outing_id:outing,
      terms:{...invite,action:'invite',handle:cohost.handle}});
    assert.equal(invited.state,'pending');
    assert.equal((await rpc('roam_host_invites',{actor:cohost.id,outing_id:outing,
      terms:{...invite,action:'accept'}})).state,'accepted');
    const act = (actor,action,extra={}) => rpc('roam_admission_command',{
      p_outing:outing,p_actor:actor,p_key:randomUUID(),p_command:{action,checkpoint:1,...extra}});
    if (started) assert.equal((await act(host.id,'start')).outcome,'started');
    const view = await rpc('roam_read_admission',{p_outing:outing,p_actor:guest.id});
    assert.equal(view.started,started);
    assert.equal(view.canRequest,true);
    assert.equal(view.remaining,4);
    const panel = await rpc('roam_ranked_city_panel',{actor:guest.id,city_key:'Probe City',
      qty:2,place_key:place,prefer_available:false});
    assert.ok(Array.isArray(panel.cards));
    const live = panel.cards.find(c=>c.id===outing);
    const upcoming = async (actor,qty=2) => (await rpc('roam_upcoming_panel',{
      actor,city_key:'Probe City',qty,place_key:place})).cards;
    const scheduled = (await upcoming(guest.id)).find(c=>c.id===outing);
    assert.equal(Boolean(live),started,'live results remain started-only');
    assert.equal(Boolean(scheduled),!started,'upcoming results remain pre-start only');
    const selected = started ? live : scheduled;
    assert.ok(selected?.card && selected.party===2 && selected.checkpoint===1);
    if (!started) {
      assert.equal(selected.upcoming,true);
      assert.equal(selected.waitlist,false);
      assert.equal(Date.parse(selected.requestUntil),Date.parse(terms.requestUntil));
      assert.deepEqual(await upcoming(cohost.id),[]);
      assert.deepEqual(await upcoming(guest.id,5),[]);
      const wrong = async (actor,party) => act(actor,'request',{party,card:selected.card});
      assert.equal((await wrong(other.id,2)).error,'review_selection_again');
      assert.equal((await wrong(guest.id,1)).error,'review_selection_again');
      assert.equal((await act(guest.id,'request',{party:2})).error,'review_selection_again');
      assert.equal(await world.root.one('SELECT count(*)::int FROM public.roam_parties WHERE outing_id=$1',[outing]),0);
    }
    const request = {p_outing:outing,p_actor:guest.id,p_key:randomUUID(),
      p_command:{action:'request',checkpoint:1,party:2,card:selected.card}};
    const result = await rpc('roam_admission_command',request);
    assert.equal(result.outcome,'pending');
    assert.deepEqual(await rpc('roam_admission_command',request),result);
    if (!started) {
      assert.deepEqual(await upcoming(guest.id),[]);
      assert.equal((await act(guest.id,'request',{party:2,card:selected.card})).error,'review_selection_again');
      const approved = await act(host.id,'approve',{bookerId:guest.id,requestId:request.p_key,party:2});
      assert.equal(approved.outcome,'approved');
      const [expired,waiting] = [(await upcoming(other.id,3))[0],(await upcoming(other.id,3))[0]];
      assert.equal(waiting.waitlist,true);
      assert.equal(waiting.remaining,2);
      await all("UPDATE public.roam_reviewed_cards SET expires_at=clock_timestamp() WHERE token=$1",[expired.card]);
      assert.equal((await act(other.id,'waitlist',{party:3,card:expired.card})).error,'review_selection_again');
      assert.equal((await act(other.id,'waitlist',{party:3,card:waiting.card})).outcome,'waitlisted');
      assert.equal(Number(await world.root.one('SELECT public.roam_seats_used($1,clock_timestamp())',[outing])),2);
    }
    evidence.cases.push({started,canRequest:view.canRequest,matchingCard:Boolean(selected?.card),
      source:started ? "live" : "upcoming",
      outcome:result.outcome ?? null,error:result.error ?? null});
    if (started) {
      assert.ok(selected?.card,'started control must issue a reviewed card');
      assert.equal(result.outcome,'pending');
    }
  }
  const future = evidence.cases[1];
  assert.ok(future.matchingCard && future.outcome === 'pending',
    'Public pre-start request could not be made through the reviewed city panel');
} finally {
  try { await world.close(); }
  finally {
    console.log(JSON.stringify(evidence));
    writeFileSync(process.argv[2],JSON.stringify(evidence,null,2)+'\n');
  }
}
