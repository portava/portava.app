import { lastCall } from './last-call.mjs';
import { assistance } from './assistance.mjs';
import { Unsupported, admission, actionReply, wireKey } from './admission.mjs';
import { publish, reviewedCard } from './publication.mjs';
import { iso, detailReply, hostView, travelerView } from './observations.mjs';

// Bind identities and review tokens before the first transmission. A retry
// can still reach its stored receipt after the card or request window expires.
export async function ordinary(env,fixture,params) {
  const id = (...args)=>wireKey(JSON.stringify(args));
  const handle = name=>'jr_'+id('person',name).slice(0,12);
  const names = Object.create(null);
  const people = new Map(), venues = new Map(), bindings = new Map();
  const outings = new Map(fixture.occurrences.map(o=>[o.id,o]));
  let sequence=0;
  async function person(name) {
    if (!name) throw new Unsupported('Missing actor');
    if (!people.has(name)) people.set(name,(async()=>{
      const uid=id('person',name);
      await env.all('INSERT INTO auth.users(id,email) VALUES ($1,$2)',[uid,uid+'@example.invalid']);
      await env.all(`INSERT INTO profiles(id,handle,name,is_private) VALUES ($1,$2,'Journey',false)
        ON CONFLICT(id) DO UPDATE SET handle=excluded.handle,is_private=false`,[uid,handle(name)]);
      names[uid]=name;
      return uid;
    })());
    return people.get(name);
  }
  async function send(actor,path,body,interrupt) {
    return env.send(await person(actor),path,body,interrupt);
  }
  for (const o of outings.values()) {
    for (const host of o.hosts) await person(host);
    if (!venues.has(o.venue)) {
      venues.set(o.venue,o.city);
      await env.all("INSERT INTO places(id,name,normalized_name,city,status) VALUES ($1,$2,$3,$4,'active')",
        [id('venue',o.venue),o.venue,o.venue.toLowerCase(),o.city]);
    } else if (venues.get(o.venue)!==o.city) throw new Unsupported('Ambiguous venue');
    await env.all('INSERT INTO posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)',
      [id('post',o.id),await person(o.hosts[0]),id('venue',o.venue)]);
    await publish(o,params,{id,handle,send});
  }
  async function read(actor,occ) {
    const reply=await send(actor,'/roam/outings/'+id('outing',occ));
    if (reply.status!==200 || reply.body?.id!==id('outing',occ))
      throw new Unsupported('Missing outing detail: '+occ+' HTTP '+reply.status);
    return reply.body;
  }
  const assisted=assistance({send,id,read,outings,all:env.all});
  await assisted.setup(fixture.people);
  const late=lastCall({env,send,id,read,outings,person,names,params});
  await late.setup();
  async function prepare(cmd) {
    if (['link','unlink'].includes(cmd.op)) {
      if (!outings.has(cmd.occ)) throw new Unsupported('Missing calendar outing');
      const save=cmd.op==='link';
      return async interrupt=>{
        const r=await send(cmd.actor,'/roam/calendar',{action:save?'save':'remove',outing:id('outing',cmd.occ)},interrupt);
        if (interrupt) return;
        if (r.status!==200 || r.body?.error) return actionReply(r.status,r.body);
        if (r.body?.linked!==save) throw new Unsupported('Missing calendar acknowledgement');
        return {outcome:'ok'};
      };
    }
    const delivery=await late.prepare(cmd);
    if (delivery) return delivery;
    const recovery=await assisted.prepare(cmd);
    if (recovery) return recovery;
    const o=outings.get(cmd.occ);
    if (!o) throw new Unsupported('No ordinary outing for '+cmd.op);
    const stepKey=cmd.key ?? 'generated:'+ ++sequence;
    const identity=JSON.stringify([cmd.actor,o.id,stepKey]);
    const actor=await person(cmd.actor);
    if (cmd.target) await person(cmd.target);
    if (!bindings.has(identity)) bindings.set(identity,(async()=>{
      const row=await read(cmd.actor,o.id);
      const bookerId=cmd.target && id('person',cmd.target);
      const member=bookerId ? row.queue?.find(p=>p.bookerId===bookerId) : row.mine;
      const card=['request','join_waitlist'].includes(cmd.op)
        ? await reviewedCard(cmd,o,{id,send,now:env.now}) : undefined;
      return {outing:row.id,checkpoint:row.checkpoint,meetUntil:row.meetUntil,iso,stepKey,
        requestId:member?.requestId,party:member?.party,bookerId,card};
    })());
    const ctx=await bindings.get(identity);
    if (cmd.target && id('person',cmd.target)!==ctx.bookerId)
      throw new Unsupported('Changed target has no bound review');
    const {path,body}=admission(cmd,ctx);
    return async interrupt=>{
      const reply=await env.send(actor,path,body,interrupt);
      if (interrupt) return;
      if (cmd.op==='detail' && reply.status===200) return detailReply(reply.body,env.now);
      return actionReply(reply.status,reply.body);
    };
  }
  async function observe() {
    const occurrences={}, parties={};
    for (const o of outings.values()) {
      occurrences[o.id]=hostView(await read(o.hosts[0],o.id),names,env.now);
      parties[o.id]={};
      for (const actor of people.keys()) {
        const state=travelerView(await read(actor,o.id),actor,env.now);
        if (state) parties[o.id][actor]=state;
      }
    }
    const calendar=Object.create(null);
    for (const actor of people.keys()) {
      const r=await send(actor,'/roam/calendar',{action:'list'});
      if (r.status!==200 || !Array.isArray(r.body?.items)) throw new Unsupported('Missing calendar');
      for (const item of r.body.items) {
        const occ=[...outings.keys()].find(name=>id('outing',name)===item.id);
        if (!occ || calendar[actor]?.[occ]) throw new Unsupported('Unknown or duplicate calendar entry');
        calendar[actor] ??= Object.create(null);
        calendar[actor][occ]={linked:true,confirmed:item.confirmed,occurrence_status:item.status,
          needs_reconfirm:item.needsReconfirm,shown_checkpoint:item.checkpoint,
          accepted_checkpoint:item.acceptedCheckpoint,party:item.party};
      }
    }
    return {occurrences,parties,calendar,backups:await assisted.backups(),offers:await late.offers()};
  }
  return {observe,prepare,command:async cmd=>(await prepare(cmd))(),
    async concurrent(cmds) {
      const ready=await Promise.all(cmds.map(prepare));
      return env.overlap(cmds.map(cmd=>id('outing',cmd.occ)),ready,
        cmds.filter(cmd=>cmd.op==='release_backup').length);
    }};
}
