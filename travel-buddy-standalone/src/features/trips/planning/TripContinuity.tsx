import React,{useRef,useState} from 'react';
import {Share,Text,View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {uuid} from 'expo-modules-core';
import {router} from 'expo-router';
import {z} from 'zod';
import {Button} from '../../eventMenu/controls.tsx';
import {space} from '../../../theme/tokens.ts';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../../services/ownedApiRequest.ts'; import {formatStoredInstant,tr,withoutMarks} from '../../../i18n/index.ts'; import {dotted} from '../../../lib/inLine.ts';

const id=z.string().uuid();
const place=z.object({item:id,name:z.string()});
const page=z.object({version:z.number().int(),organizer:id,status:z.string(),next:id.nullable(),
  successors:z.array(z.object({id,name:z.string().nullable()})),places:z.array(place),
  pending:z.object({offer:id,successor:id}).nullable()});
const snapshot=z.object({created_at:z.string(),timezone:z.string(),scope:z.enum(['selected_public_places','selected_public_activities']),source_state:z.literal('visible_at_export'),
  places:z.array(z.object({name:z.string(),city:z.string().nullable(),source_updated:z.string().nullable()}))});

export function TripContinuity({tripId,onChanged}:{tripId:string;onChanged:()=>void}) {
  const viewer=usePrivateSurfaceKey();
  return <Continuity key={viewer+tripId} tripId={tripId} onChanged={onChanged}/>;
}

function Continuity({tripId,onChanged}:{tripId:string;onChanged:()=>void}) {
  const base='/api/trips/'+tripId+'/continuity';
  const [view,setView]=useState<z.infer<typeof page>|null>(null);
  const [selected,select]=useState<string[]>([]);
  const [message,tell]=useState('');
  const [document,setDocument]=useState('');
  const [copied,setCopied]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const account=useRef(captureMessagingOwnerRequest());
  type Action='read'|'more'|'copy'|'export'|'offer'|'accept'|'decline'|'withdraw';
  async function run(action:Action,successor?:string) {
    const owner=captureMessagingOwnerRequest();
    if(!owner || running.current || (view && !account.current?.isCurrent()))return;
    account.current=owner;
    running.current=true;setBusy(true);tell('');setDocument('');setCopied('');
    try {
      if(action==='read'||action==='more'){
        const cursor=action==='more'?view?.next:null;
        const res=await fetchOwnedApi(base+(cursor?'?after='+encodeURIComponent(cursor):''),{owner});
        if(!res.ok)throw new Error();
        const next=page.parse(await res.json());
        if(!owner.isCurrent())return;
        if(cursor && view?.version!==next.version)throw new Error();
        setView(cursor && view?{...next,places:[...view.places,...next.places]}:next);
        if(!cursor)select([]);
        return;
      }
      if(!view)return;
      const items=selected;
      const request=uuid.v4();
      let body:object, path:string;
      if(action==='export'||action==='copy'){
        path=action;body={version:view.version,items};
        if(action==='copy'){
          const key='trips:copy:'+owner.ownerId+':'+tripId;
          const fingerprint=JSON.stringify([view.version,items]);
          const prior=z.object({fingerprint:z.string(),command:id}).safeParse(JSON.parse(await AsyncStorage.getItem(key)??'null'));
          const command=prior.success && prior.data.fingerprint===fingerprint?prior.data.command:request;
          await AsyncStorage.setItem(key,JSON.stringify({fingerprint,command}));
          body={...body,command};
        }
      } else {
        path='handover';body={version:view.version,action,successor:successor??view.pending?.successor,
          offer:action==='offer'?request:view.pending?.offer,command:request};
      }
      if(!owner.isCurrent())return;
      const res=await fetchOwnedApi(base+'/'+path,{owner,method:'POST',body});
      if(!res.ok)throw new Error();
      const result=await res.json();
      if(!owner.isCurrent())return;
      if(action==='copy'){setCopied(id.parse(result.trip));return;}
      if(action==='export'){
        const data=snapshot.parse(result);
        setDocument([data.scope==='selected_public_places'?tr('system.sharePlaces'):tr('system.shareActivities'),tr('system.shareSnapshotCreated',{date:formatStoredInstant(data.created_at),timeZone:data.timezone}),
          tr('system.shareSnapshotNote'),
          ...data.places.map(p=>dotted(p.name,p.city,p.source_updated && tr('system.shareSourceUpdated',{date:formatStoredInstant(p.source_updated)})))].join('\n'));return;
      }
      setView(null);select([]);tell(action==='offer'?tr('tripPayments.offerSentCurrentOrganizerStaysCharge'):
        action==='accept'?tr('tripPayments.organizerHandoverAccepted'):tr('tripPayments.offerClosed'));onChanged();
    } catch {
      if(owner.isCurrent()){setView(null);select([]);tell(tr('tripPayments.readCurrentTripBeforeTryingAgain'));}
    } finally {running.current=false;if(owner.isCurrent())setBusy(false);}
  }
  const me=account.current?.ownerId;
  return <View style={{gap:space.sm}}>
    <Button label={view?tr('tripPayments.refreshTripOptions'):tr('tripPayments.copyExportHandOverTrip')} disabled={busy} onPress={()=>void run('read')}/>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {view && <>
      <Text>{tr('tripPayments.selectPublicPlacesEventsOutingsTrails')}</Text>
      {view.places.map(p=><Button key={p.item} label={p.name} selected={selected.includes(p.item)} disabled={busy || (selected.length>=100 && !selected.includes(p.item))}
        onPress={()=>{select(old=>old.includes(p.item)?old.filter(x=>x!==p.item):[...old,p.item].slice(0,100));setDocument('');setCopied('');}}/>)}
      {view.next && <Button label={tr('tripPayments.morePlaces')} disabled={busy} onPress={()=>void run('more')}/>}
      {selected.length>0 && <><Button label={tr('tripPayments.createPrivateDraft')} disabled={busy} onPress={()=>void run('copy')}/>
        <Button label={tr('tripPayments.previewDatedExport')} disabled={busy} onPress={()=>void run('export')}/></>}
      {!!copied && <Button label={tr('tripPayments.openCopiedTrip')} onPress={()=>router.push(('/trip/'+copied) as never)}/>}
      {!!document && <><Text>{document}</Text><Button label={tr('tripPayments.shareThisSnapshot')} onPress={()=>{
        if(account.current?.isCurrent())void Share.share({message:withoutMarks(document)}).catch(()=>tell(tr('tripPayments.theShareSheetCouldNotOpen')));}}/></>}
      {!['completed','archived','cancelled'].includes(view.status) && (view.pending?
        <><Text>{tr('tripPayments.theCurrentOrganizerStaysResponsible')}</Text>
          {view.pending.successor===me && <><Button label={tr('tripPayments.acceptOrganizerRole')} disabled={busy} onPress={()=>void run('accept')}/>
          <Button label={tr('tripPayments.declineOrganizerRole')} disabled={busy} onPress={()=>void run('decline')}/></>}
          {view.organizer===me && <Button label={tr('tripPayments.withdrawHandoverOffer')} disabled={busy} onPress={()=>void run('withdraw')}/>}</>:
        view.successors.map(s=><Button key={s.id} label={tr('tripPayments.offerOrganizerRoleTo', { name: (s.name||s.id) })} disabled={busy} onPress={()=>void run('offer',s.id)}/>))}
    </>}
  </View>;
}
