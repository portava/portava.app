import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {useMediaSurfaceActivity} from '../../../hooks/useMediaSurfaceActivity.ts';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {removeAllOutcomeResponses} from './memoryApi.ts';
import {telegraphPalette} from '../theme/telegraphTheme.ts';import {pressedLook,say} from '../ui/look.ts';
export function ClearOutcomeFeedback(){const scope=usePrivateSurfaceKey();return <OwnedClear key={scope}/>;}
function OwnedClear(){
 'use no memo'; const p=telegraphPalette('light'), /* its page is paper in both schemes */ owner=useMemo(()=>captureMessagingOwnerRequest(),[]),controller=useRef<AbortController|null>(null),lock=useRef(false);
 const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>()=>controller.current?.abort(),[]);
 const activity=useMediaSurfaceActivity(()=>{controller.current?.abort();lock.current=false;setBusy(false);setConfirm(false);setMessage('');});
 async function remove(){
  if(!owner?.isCurrent()||!activity.isCurrent()||lock.current)return;
  const abort=new AbortController();controller.current=abort;lock.current=true;setBusy(true);setMessage('');
  const result=await removeAllOutcomeResponses({owner,signal:abort.signal,isCurrent:activity.isCurrent});
  if(abort.signal.aborted||!owner.isCurrent()||!activity.isCurrent())return;
  lock.current=false;setBusy(false);if(result.ok){setConfirm(false);setMessage('Your coordination feedback has been removed.');}else setMessage('Your feedback could not be removed. Please try again.');
 }
 if(!activity.active||!owner?.isCurrent())return null;
 return <View style={{gap:14,padding:18}}><Text style={{...say.body,color:p.mute}}>Remove all optional answers about whether you met up, including plans you no longer have access to.</Text>
 <Pressable accessibilityRole="button" accessibilityLabel={confirm?'Remove all my answers':'Clear my coordination feedback'} accessibilityState={{disabled:busy,busy}} disabled={busy} onPress={()=>confirm?void remove():setConfirm(true)} style={({pressed})=>[{minHeight:48,justifyContent:'center',alignItems:'center',borderRadius:24,paddingHorizontal:20,backgroundColor:p.surfaceRaised},pressed&&pressedLook]}><Text style={{...say.button,color:confirm?p.danger:p.recvText}}>{busy?'Removing…':confirm?'Remove all my answers':'Clear my coordination feedback'}</Text></Pressable>
 {confirm&&!busy&&<Pressable accessibilityRole="button" onPress={()=>setConfirm(false)} style={({pressed})=>[{minHeight:44,justifyContent:'center',alignItems:'center'},pressed&&pressedLook]}><Text style={{...say.button,color:p.recvText}}>Cancel</Text></Pressable>}
 {Boolean(message)&&<Text accessibilityLiveRegion="polite" style={{...say.body,color:p.mute}}>{message}</Text>}</View>;
}
