import {tripInstantLabel} from '../../features/trips/shared/tripLocalTime.ts';
import {meetupWallUtc} from '../../lib/meetupTime.ts';
import React,{useEffect,useRef,useState} from 'react';
import {Button,Text,TextInput,View} from 'react-native';
import {z} from 'zod';
import {usePrivateSurfaceKey} from '../../hooks/usePrivateSurfaceKey.ts';
import {captureMessagingOwnerRequest} from '../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../services/ownedApiRequest.ts'; import { codeText, formatDateTime, tr } from '../../i18n/index.ts';

const choice=z.object({id:z.string().uuid(),title:z.string(),linked:z.boolean(),note:z.string().nullable()});
const linked=z.object({id:z.string().uuid(),title:z.string(),status:z.string(),start:z.string().nullable(),end:z.string().nullable(),note:z.string(),
  shownStart:z.string().nullish(),shownEnd:z.string().nullish()}); // as it was booked, unless that is an exact time: an hour without an offset, or only a day
/** Bookings of others that the server left out. */
const notShown:Record<string,string>={more:tr('itinerary.thereMoreLinkedBookingsNotShown'),
  unchecked:tr('itinerary.weCouldNotCheckWhetherOthersHave')};
function when(shown:string|null|undefined,stored:string,zone?:string|null):string {
  const wall=meetupWallUtc(shown);
  if(!wall)return tripInstantLabel(stored,zone);
  return formatDateTime(wall, {month:'short',day:'numeric',...(shown?.length===10?{}:{hour:'2-digit',minute:'2-digit'}),timeZone:'UTC'});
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
        setMessage(trips.length?tr('itinerary.theSelectedTripCanSeeBookingTitle'):tr('itinerary.noOtherTripsAvailable'));
      }else{
        const rows=z.array(linked).parse(data.links);setLinks(rows);setMessage(notShown[String(data.notShown)]??(rows.length?'':tr('itinerary.noLinkedBookings')));
      }
    }catch{if(owner.isCurrent()){setChoices([]);setLinks([]);setMessage(tr('itinerary.couldNotReadCurrentLinksTryAgain'));}}
    finally{if(owner.isCurrent())setBusy(false);}
  }
  return <View><Button title={reservation?tr('itinerary.linkBookingAnotherTrip'):tr('itinerary.showBookingsLinkedFromOtherTrips')} disabled={busy} onPress={()=>void load()}/>
    {message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {choices.map(t=><View key={t.id}><Text>{t.title}</Text>
      <TextInput accessibilityLabel={tr('itinerary.noteFor', { title: t.title })} value={notes[t.id]??''} maxLength={1000} onChangeText={v=>setNotes(n=>({...n,[t.id]:v}))}/>
      <Button title={t.linked?tr('itinerary.saveTripNote'):tr('itinerary.shareScheduleWith', { title: t.title })} disabled={busy} onPress={()=>void load({action:'link',trip:t.id,version:reservation?.version,note:notes[t.id]??''})}/>
      {t.linked && <Button title={tr('itinerary.removeLinkFrom', { title: t.title })} disabled={busy} onPress={()=>void load({action:'unlink',trip:t.id})}/>}</View>)}
    {links.map(r=><View key={r.id}><Text>{r.title} · {codeText(r.status)}</Text>
      {r.start && <Text>{when(r.shownStart,r.start,zone)}{r.end?' – '+when(r.shownEnd,r.end,zone):''}</Text>}
      {!!r.note && <Text>{r.note}</Text>}</View>)}
  </View>;
}
