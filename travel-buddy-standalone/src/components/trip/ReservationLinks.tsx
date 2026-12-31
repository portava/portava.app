import {tripInstantLabel} from '../../features/trips/shared/tripLocalTime.ts';
import {meetupWallUtc} from '../../lib/meetupTime.ts';
import React,{useEffect,useRef,useState} from 'react';
import {StyleSheet,Text,View} from 'react-native';
import {brand,corner} from '../../theme/brand.ts';
import {PlanButton,PlanField} from '../../features/trips/planning/planKit.tsx';
import {z} from 'zod';
import {usePrivateSurfaceKey} from '../../hooks/usePrivateSurfaceKey.ts';
import {captureMessagingOwnerRequest} from '../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../services/ownedApiRequest.ts';

const choice=z.object({id:z.string().uuid(),title:z.string(),linked:z.boolean(),note:z.string().nullable()});
const linked=z.object({id:z.string().uuid(),title:z.string(),status:z.string(),start:z.string().nullable(),end:z.string().nullable(),note:z.string(),
  shownStart:z.string().nullish(),shownEnd:z.string().nullish()}); // as it was booked, unless that is an exact time: an hour without an offset, or only a day
/** Bookings of others that the server left out. */
const notShown:Record<string,string>={more:'There are more linked bookings that are not shown to you.',
  unchecked:'We could not check whether others have linked bookings here. Try again in a moment.'};
function when(shown:string|null|undefined,stored:string,zone?:string|null):string {
  const wall=meetupWallUtc(shown);
  if(!wall)return tripInstantLabel(stored,zone);
  return wall.toLocaleString([],{month:'short',day:'numeric',...(shown?.length===10?{}:{hour: 'numeric',minute:'2-digit'}),timeZone:'UTC'});
}
type Props={trip:string;zone?:string|null;reservation?:{id:string;version:number}};
export function ReservationLinks(props:Props) {
  const viewer=usePrivateSurfaceKey();
  return <Links key={[viewer,props.trip,props.reservation?.id,props.reservation?.version].join('/')} {...props}/>;
}
function Links({trip,reservation,zone}:Props) {
  const [choices,setChoices]=useState<z.infer<typeof choice>[]>([]);
  const [links,setLinks]=useState<z.infer<typeof linked>[]>([]);
  const [notes,setNotes]=useState<Record<string,string>>({});
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const request=useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  useEffect(()=>()=>request.current?.invalidate(),[]);
  async function load(body?:object) {
    request.current?.invalidate();
    const owner=captureMessagingOwnerRequest();request.current=owner;
    if(!owner)return;
    setBusy(true);
    try {
      const path=reservation?'reservations/'+reservation.id+'/links':'linked-reservations';
      const res=await fetchOwnedApi('/api/trips/'+trip+'/'+path,{owner,...(body?{method:'POST',body}:{})});
      if(!res.ok)throw new Error();
      const data=await res.json();
      if(!owner.isCurrent())return;
      if(reservation){
        const trips=z.array(choice).parse(data.trips);
        setChoices(trips);setNotes(Object.fromEntries(trips.map(t=>[t.id,t.note??''])));
        setMessage(trips.length?'The selected trip can see the booking title, status, dates and its own note.':'No other trips are available.');
      }else{
        const rows=z.array(linked).parse(data.links);setLinks(rows);setMessage(notShown[String(data.notShown)]??(rows.length?'':'No linked bookings.'));
      }
    }catch{if(owner.isCurrent()){setChoices([]);setLinks([]);setMessage('Could not read the current links. Try again.');}}
    finally{if(owner.isCurrent())setBusy(false);}
  }
  return <View style={[s.block,!!reservation&&s.under]}><LinkButton own={!reservation} title={reservation?'Link booking to another trip':'Show bookings linked from other trips'} disabled={busy} onPress={()=>void load()}/>
    {message ? <Text style={s.text} accessibilityLiveRegion="polite">{message}</Text> : null}
    {choices.map(c=><View key={c.id} style={s.block}><Text style={s.title}>{c.title}</Text>
      <PlanField style={s.input} placeholder="Note for this trip (optional)" accessibilityLabel={'Note for '+c.title} value={notes[c.id]??''} maxLength={1000} onChangeText={v=>setNotes(n=>({...n,[c.id]:v}))}/>
      <LinkButton title={c.linked?'Save trip note':'Share schedule with '+c.title} disabled={busy} onPress={()=>void load({action:'link',trip:c.id,version:reservation?.version,note:notes[c.id]??''})}/>
      {c.linked && <LinkButton title={'Remove link from '+c.title} disabled={busy} onPress={()=>void load({action:'unlink',trip:c.id})}/>}</View>)}
    {links.map(r=><View key={r.id} style={s.linked}><Text style={s.title}>{r.title} · {r.status.replace(/_/g,' ')}</Text>
      {r.start && <Text style={s.text}>{when(r.shownStart,r.start,zone)}{r.end?' to '+when(r.shownEnd,r.end,zone):''}</Text>}
      {!!r.note && <Text style={s.text}>{r.note}</Text>}</View>)}
  </View>;
}

/** `own`: straight on the page. Otherwise it lies on a ticket. */
function LinkButton({title,disabled,onPress,own}:{title:string;disabled:boolean;onPress:()=>void;own?:boolean}) {
  return <PlanButton label={title} disabled={disabled} onPress={onPress} tone={own?'soft':'paper'} wide={own}/>;
}

const s=StyleSheet.create({
  block:{gap:8},
  under:{marginTop:12},
  linked:{gap:3,borderRadius:corner.ticket,padding:18,backgroundColor:brand.soft},
  title:{fontSize:17,lineHeight:22,fontWeight:'700',letterSpacing:-0.35,color:brand.ink},
  text:{fontSize:15,lineHeight:21,letterSpacing:-0.15,color:brand.secondary},
  input:{marginTop:0},
});
