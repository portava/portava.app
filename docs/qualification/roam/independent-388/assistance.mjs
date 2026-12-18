import { Unsupported, actionReply } from './admission.mjs';
import { iso, unavailable } from './observations.mjs';

const path='/roam/assistance';
const lanes=new Map([['early','early'],['late','last']]);
export function assistance({send,id,read,outings,all}) {
  const targets=new Map([...outings.keys()].map(name=>[id('outing',name),name]));
  const shown=new Map();
  const lookup=(actor,source,target,revision)=>JSON.stringify([actor,source,target,revision]);
  async function query(actor,body) {
    const r=await send(actor,path,body);
    if (r.status!==200 || r.body?.error)
      throw new Unsupported('Missing '+body.action+' review: '+(r.body?.error ?? r.status));
    return r.body;
  }
  async function consent(actor,kind,value,interrupt) {
    if (!lanes.has(kind) || typeof value!=='boolean') throw new Unsupported('Invalid consent');
    const r=await send(actor,path,{action:'consent',lane:lanes.get(kind),enabled:value},interrupt);
    if (interrupt) return;
    if (r.status!==200 || r.body?.error) return actionReply(r.status,r.body);
    if (r.body?.enabled!==value) throw new Unsupported('Consent acknowledgement missing');
    return {outcome:'ok'};
  }
  async function setup(people) {
    for (const [actor,p] of Object.entries(people ?? {})) {
      for (const kind of lanes.keys()) {
        const reply=await consent(actor,kind,p['consent_'+kind] ?? false);
        if (reply.outcome!=='ok') throw new Unsupported('Cannot set initial consent: '+reply.reason);
      }
      const prefs=await query(actor,{action:'preferences'});
      if (prefs.early!==(p.consent_early ?? false) || prefs.last!==(p.consent_late ?? false))
        throw new Unsupported('Consent readback differs');
    }
  }
  async function prepare(c) {
    const {actor,op,occ,source}=c;
    if (op==='set_consent') return interrupt=>consent(actor,c.kind,c.value,interrupt);
    const submit=(body,normalize)=>async interrupt=>{
      const r=await send(actor,path,body,interrupt);
      if (interrupt) return;
      if (r.status!==200 || r.body?.error) {
        const reason=new Map([['already_bound','already_filed'],['offer_unavailable','offer_invalid'],
          ['review_selection_again','stale_revision']]).get(r.body?.error);
        return reason ? {outcome:'rejected',reason} : actionReply(r.status,r.body);
      }
      return {outcome:'ok',...normalize(r.body)};
    };
    if (op==='show_backup') {
      if (c.opened!==true) throw new Unsupported('No open flag on assistance endpoint');
      const {denials}=await query(actor,{action:'denials'});
      const matches=denials.filter(d=>d.source===id('outing',source));
      if (matches.length!==1) throw new Unsupported('Need one visible capacity denial');
      const {denial,venue}=matches[0];
      return submit({action:'open',source:matches[0].source,lane:'early',denial,venue},r=>({
        options:r.cards.map(({token,outing,party,checkpoint:revision})=>{
          const target=targets.get(outing);
          if (!target || !token) throw new Unsupported('Unrecognized backup card');
          shown.set(lookup(actor,source,target,revision),{token,owner:actor,target,revision,party});
          return {target,party,revision};
        }),
      }));
    }
    if (op==='file_backup') {
      if (c.tapped!==true) throw new Unsupported('No tap flag on filing endpoint');
      const card=shown.get(lookup(actor,source,c.target,c.revision));
      if (!card) throw new Unsupported('No matching reviewed backup');
      return submit({action:'file',token:card.token},r=>({backup_state:r.current,actual_party:r.party}));
    }
    if (op!=='grant_backup' && op!=='release_backup') return;
    const o=outings.get(occ);
    if (!o?.early) throw new Unsupported('Missing early window');
    const {checkpoint}=await read(actor,occ);
    const base={outing:id('outing',occ),checkpoint};
    if (op==='grant_backup') {
      const {file_from,file_until,release_at}=o.early;
      const cutoff=iso(o.meet_until);
      const grant=id('early',occ,actor,checkpoint);
      return submit({...base,action:'grant',lane:'early',id:grant,opens:iso(file_from),closes:iso(file_until),
        releaseAt:iso(release_at),releaseUntil:iso(Math.min(o.decision_until,o.meet_until)),
        cutoff,publicClose:cutoff,marginUntil:cutoff,pendingSeconds:60,delaySeconds:0,entrySeconds:0,offerSeconds:60},
        r=>{if (r.grant!==grant) throw new Unsupported('Missing grant receipt');});
    }
    const {grants}=await query(actor,{action:'grants',...base});
    const grant=grants.find(g=>g.lane==='early')?.id;
    if (!grant) throw new Unsupported('Missing host grant');
    const {tickets}=await query(actor,{action:'queue',...base,grant});
    const reviewed=tickets.filter(t=>t.state==='filed').map(t=>t.token);
    const owners=new Map([...shown.values()].map(card=>[card.token,card.owner]));
    const accepted=c.accept.map(name=>{
      const matches=reviewed.filter(token=>owners.get(token)===name);
      if (matches.length!==1) throw new Unsupported('No unique reviewed applicant');
      return matches[0];
    });
    return submit({action:'release',...base,grant,accepted,reviewed},r=>({
      results:Object.fromEntries(r.release.map(({token,outcome})=>{
        if (!owners.has(token)) throw new Unsupported('Unknown release token');
        return [owners.get(token),outcome];
      })),
    }));
  }
  async function backups() {
    const rows=[];
    // Use the same ordering columns as the host queue across all grants.
    // Read each current status through its owner, including after a lost reply.
    const filed=await all(`SELECT token FROM public.roam_assisted_offers
      WHERE lane='early' AND filed_at IS NOT NULL ORDER BY filed_at,seq`);
    const cards=new Map([...shown.values()].map(card=>[card.token,card]));
    for (const {token} of filed) {
      const card=cards.get(token);
      if (!card) return unavailable;
      const {owner,target,revision}=card;
      const r=await send(owner,path,{action:'status',token});
      if (r.status!==200 || r.body?.token!==token || !r.body.current) return unavailable;
      rows.push({owner,target,revision,party:r.body.party,status:r.body.current,seats:unavailable});
    }
    return rows;
  }
  return {prepare,setup,backups};
}
