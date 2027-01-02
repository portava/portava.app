import { Unsupported, actionReply } from './admission.mjs';
import { iso, tick, unavailable } from './observations.mjs';

const path='/roam/assistance';
export function lastCall({env,send,id,read,outings,person,names,params}) {
  const byId=new Map([...outings.keys()].map(name=>[id('outing',name),name]));
  const publishers=new Map();
  async function setup() {
    for (const o of outings.values()) {
      if (!o.lastcall || publishers.has(o.venue)) continue;
      const actor='bulletin-'+id('venue',o.venue);
      const end=Math.max(...[...outings.values()].filter(p=>p.venue===o.venue).map(p=>p.end));
      await env.all('INSERT INTO roam_bulletin_owners(venue,principal,city,expires_at) VALUES ($1,$2,$3,$4)',
        [id('venue',o.venue),await person(actor),o.city,iso(end)]);
      publishers.set(o.venue,{actor,revision:0,end});
    }
  }
  async function jobs() {
    return env.all(`SELECT j.token,j.viewer,j.state AS job,x.state,x.party,x.expires,g.outing_id,g.checkpoint,
      (SELECT count(*)::int FROM notifications n WHERE n.user_id=j.viewer AND n.event_type='roam_last_call'
        AND n.action_url='/roam/offer/'||j.token) AS notices
      FROM roam_delivery_jobs j JOIN roam_assisted_offers x USING(token)
      JOIN roam_assistance_grants g ON g.id=x.grant_id WHERE x.lane='last' ORDER BY x.seq`);
  }
  async function offers() {
    return (await jobs()).map(j=>({
      owner:names[j.viewer],target:byId.get(j.outing_id),party:j.party,revision:j.checkpoint,
      expires:tick(j.expires),state:j.state,seats:unavailable,provider_acceptances:j.notices,
    }));
  }
  async function named(owner,occ) {
    const matches=(await jobs()).filter(j=>names[j.viewer]===owner && byId.get(j.outing_id)===occ);
    if (matches.length!==1) throw new Unsupported('Need one named offer');
    return matches[0];
  }
  async function prepare(c) {
    const {actor,occ,owner,op}=c;
    const o=outings.get(occ);
    if (!o?.lastcall) return;
    const post=(who,url,body,normalize)=>async interrupt=>{
      const r=await send(who,url,body,interrupt);
      if (interrupt) return;
      if (r.status!==200 || r.body?.error) {
        if (r.body?.error==='offer_unavailable') return {outcome:'rejected',reason:'offer_invalid'};
        return actionReply(r.status,r.body);
      }
      return {outcome:'ok',...normalize(r.body)};
    };
    if (op==='set_entry_minimum') {
      const p=publishers.get(o.venue);
      const revision=++p.revision;
      return post(p.actor,'/roam/venues/'+id('venue',o.venue)+'/entry-bulletin',{
        action:'publish',city:o.city,revision,allRoutes:c.all_entry_routes,
        bindingEnd:iso(p.end),minimumSeconds:c.minimum*60,
      },r=>{if (r.revision!==revision) throw new Unsupported('Bulletin not acknowledged');});
    }
    if (op==='lastcall_release') {
      const l=o.lastcall;
      if (l.offer_cap!==l.priority_end || params.LASTCALL_WALKUP_BUFFER!==1)
        throw new Unsupported('Last-call cap or walk-up buffer differs');
      const {checkpoint}=await read(actor,occ);
      const grant=id('last',occ,actor,checkpoint);
      const cutoff=iso(l.checkin_close);
      return post(actor,path,{action:'grant',id:grant,outing:id('outing',occ),checkpoint,lane:'last',
        opens:iso(l.send_from),closes:iso(l.send_until),releaseAt:iso(l.priority_end),
        releaseUntil:cutoff,cutoff,publicClose:cutoff,marginUntil:cutoff,
        entrySeconds:(l.entry_min ?? params.LASTCALL_BASE_ENTRY_MIN)*60,
        delaySeconds:l.host_delay*60,offerSeconds:params.LASTCALL_OFFER_TTL*60,
        pendingSeconds:l.pending_seconds ?? 60,
      },r=>{if (r.grant!==grant) throw new Unsupported('No last-call grant');});
    }
    // The real traveler action is distinct from automatic inventory issuance.
    if (op==='open_last_panel') {
      const r=await send(actor,path,{action:'denials'});
      const matches=r.body?.denials?.filter(d=>d.source===id('outing',c.source));
      if (matches?.length!==1) throw new Unsupported('Missing unique last-call denial');
      const {source,denial,venue}=matches[0];
      return post(actor,path,{action:'open',lane:'last',source,denial,venue},
        r=>({targets:r.cards.map(card=>byId.get(card.outing))}));
    }
    if (op==='lastcall_issue' || op==='race_issuers') return async interrupt=>{
      if (interrupt) throw new Unsupported('No issuance crash point');
      const ids=await env.issue(id('outing',occ),op==='race_issuers');
      const issued=ids.map(uid=>{
        if (!names[uid]) throw new Unsupported('Unknown offer recipient');
        return names[uid];
      }).sort();
      return {outcome:'ok',issued};
    };
    if (op==='lastcall_dispatch') {
      const job=await named(owner,occ);
      const next=await env.all(`SELECT token FROM roam_delivery_jobs WHERE (channel IS NULL OR channel='app_inbox')
        AND (state='queued' OR (state='sending' AND lease_until<=journey_clock.read_tick()))
        ORDER BY lease_until NULLS FIRST,token LIMIT 1`);
      if (next[0]?.token!==job.token) throw new Unsupported('Named job is not next in inbox queue');
      return async interrupt=>{
        const state=await env.dispatch(interrupt);
        if (interrupt) return;
        const result=await named(owner,occ);
        if (result.job!==state) throw new Unsupported('Worker did not settle named job');
        return {outcome:'ok',job:state,provider_acceptances:result.notices};
      };
    }
    if (op==='offer_open' || op==='offer_request') {
      const {token}=await named(owner,occ);
      const inspect=op==='offer_open';
      return post(actor,path,{action:inspect?'inspect':'file',token},r=>inspect
        ? {party:r.party,expires:tick(r.expires),plan_checkpoint:r.checkpoint}
        : {actual_party:r.party,membership_state:r.current==='requested'?'pending':r.current});
    }
  }
  return {setup,prepare,offers};
}
