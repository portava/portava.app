import React,{useCallback,useEffect,useRef,useState}from'react';
import{AppState,Pressable,Text,View,StyleSheet,ActivityIndicator}from'react-native';
import{useFocusEffect}from'expo-router';
import{color,space,radius,type as t}from'../../../theme/tokens.ts';
import{captureMessagingOwnerRequest}from'../../../services/messagingOwnerRequest.ts';
import{newPostDestinationOperation}from'../../../services/postDestinations.ts';
import{nearbyAvailable,type NearbyPeer}from'../../../services/tripNearby.ts';
import{tripNearbyNative}from'../../../services/tripNearbyNative.ts';
import{createTripNearbyRun,type NearbyRunState}from'../../../services/tripNearbyRun.ts';
import{usePrivateSurfaceKey}from'../../../hooks/usePrivateSurfaceKey.ts'; import { tr } from '../../../i18n/index.ts'; import { dotted } from '../../../lib/inLine.ts';
export function TripNearbyCard({tripId,hidden=false}:{tripId:string;hidden?:boolean}){const key=usePrivateSurfaceKey();return <TripNearbyInner key={key+':'+tripId+':'+hidden} tripId={tripId} hidden={hidden}/>;}
function TripNearbyInner({tripId,hidden}:{tripId:string;hidden:boolean}){
 const owner=useRef(captureMessagingOwnerRequest()).current;const mounted=useRef(true);const focused=useRef(false);
 const run=useRef<ReturnType<typeof createTripNearbyRun>|null>(null);
 const[available,setAvailable]=useState<boolean|null>(null);const[state,setState]=useState<NearbyRunState>('stopped');
 const[message,setMessage]=useState<string|null>(null);const[peers,setPeers]=useState<NearbyPeer[]>([]);const[retry,setRetry]=useState(0);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;void run.current?.stop();};},[]);
 useEffect(()=>{
  const abort=new AbortController();setAvailable(null);setMessage(null);
  if(!owner||!tripNearbyNative||hidden){setAvailable(false);return;}
  void Promise.all([nearbyAvailable(tripId,{owner,signal:abort.signal}),tripNearbyNative.capabilities()]).then(([enabled,c])=>{
   if(!abort.signal.aborted&&owner.isCurrent())setAvailable(enabled&&c.supported);
  }).catch(()=>{if(!abort.signal.aborted)setMessage(tr('tripLive.nearbyCheckpointsCouldNotChecked'));});
  return()=>abort.abort();
 },[tripId,owner,hidden,retry]);
 useFocusEffect(useCallback(()=>{focused.current=true;return()=>{focused.current=false;void run.current?.stop();};},[]));
 useEffect(()=>{const sub=AppState.addEventListener('change',s=>{if(s!=='active')void run.current?.stop();});return()=>sub.remove();},[]);
 async function start(){
  if(!owner?.isCurrent()||!available||!focused.current||AppState.currentState!=='active')return;
  setMessage(null);await run.current?.stop();
  if(!mounted.current||!focused.current||!owner.isCurrent())return;
  const next=createTripNearbyRun({tripId,sessionId:newPostDestinationOperation(),owner,durationMinutes:5,
   onState:(s,m)=>{if(mounted.current&&owner.isCurrent()&&run.current===next){setState(s);setMessage(m??null);}},
   onPeers:p=>{if(mounted.current&&owner.isCurrent()&&run.current===next)setPeers(p);}});run.current=next;
  try{await next.start();}catch{if(mounted.current&&run.current===next)setMessage(tr('tripLive.nearbyBluetoothUnavailableDevice'));}
 }
 const running=state==='active'||state==='starting';
 return <View style={s.card} testID="trip-nearby-card">
  <Text style={s.title}>{tr('tripLive.nearbyTripMembers')}</Text>
  <Text style={s.body}>{tr('tripLive.forFiveMinutesExchangeRotatingBluetooth')}</Text>
  {available===null&&!message?<ActivityIndicator accessibilityLabel={tr('tripLive.checkingNearbyAvailability')}/>:null}
  {available===false?<Text style={s.body}>{hidden?tr('tripLive.nearbySharingOffWhileGhostMode'):tr('tripLive.nearbyBluetoothNotAvailableTripAppBuild')}</Text>:null}
  {message?<Text accessibilityRole="alert" style={s.body}>{message}</Text>:null}
  {available===null&&message?<Pressable accessibilityRole="button" onPress={()=>setRetry(v=>v+1)}><Text style={s.action}>{tr('common.retry')}</Text></Pressable>:null}
  {available?<Pressable accessibilityRole="button" onPress={()=>running?void run.current?.stop():void start()} style={s.button}><Text style={s.action}>{state==='starting'?tr('tripLive.cancelStarting'):running?tr('tripLive.stopNearbySharing'):tr('tripLive.opt5Minutes')}</Text></Pressable>:null}
  {running?<Text accessibilityLiveRegion="polite" style={s.body}>{state==='starting'?tr('tripLive.preparingTemporaryNearbySharing'):tr('tripLive.nearbySharingActiveBluetoothStrength')}</Text>:null}
  {state==='active'&&peers.length===0?<Text style={s.body}>{tr('tripLive.noCurrentNearbyCheckpoints')}</Text>:null}
  {peers.map(p=><Text key={p.userId} style={s.body}>{dotted(p.handle?`@${p.handle}`:tr('tripLive.traveler'),p.proximity==='very_close'?tr('tripLive.strongNearbySignal'):p.proximity==='nearby'?tr('tripLive.nearbySignal'):p.proximity==='within_area'?tr('tripLive.inBluetoothRange'):tr('tripLive.weakBluetoothSignal'))}</Text>)}
 </View>;
}
const s=StyleSheet.create({
  card:{padding:space.md,gap:space.sm,borderRadius:radius.lg,borderWidth:1,borderColor:color.haze,backgroundColor:color.paperRaised},
  title:{...t.bodyStrong,color:color.ink},
  body:{...t.small,color:color.mute},
  button:{padding:space.md,borderWidth:1,borderColor:color.signal,borderRadius:radius.md},
  action:{...t.bodyStrong,color:color.signalStrong},
});
