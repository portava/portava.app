import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Pressable,Text,View,StyleSheet,type StyleProp,type ViewStyle,type TextStyle} from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx'; import { ClockRoom } from '../../../components/ui/ClockRoom.tsx';
import {Image} from 'expo-image';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {useMediaSurfaceActivity} from '../../../hooks/useMediaSurfaceActivity.ts';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {resolveGif,validGifId,type GifItem} from './giphyApi.ts';
import {GiphyAttribution} from './GiphyAttribution.tsx';import {pressedLook,say} from '../ui/look.ts'; import {spokenValue} from '../../../lib/spokenValue.ts';
interface Props {providerId:string;reduceMotion:boolean;dataSaver:boolean;style:StyleProp<ViewStyle>;textStyle:StyleProp<TextStyle>}
export function ProviderGifMedia(props:Props){const scope=usePrivateSurfaceKey();return <OwnedProviderGif key={`${scope}:${props.providerId}`} {...props}/>;}
function OwnedProviderGif({providerId,reduceMotion,dataSaver,style,textStyle}:Props){
 const owner=useMemo(()=>captureMessagingOwnerRequest(),[]),controller=useRef<AbortController|null>(null),alive=useRef(true);
 const [item,setItem]=useState<GifItem|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false),[playing,setPlaying]=useState(false),[full,setFull]=useState(false);
 const activity=useMediaSurfaceActivity(()=>{controller.current?.abort();setItem(null);setPlaying(false);setFull(false);setBusy(false);});
 useEffect(()=>()=>{alive.current=false;controller.current?.abort();},[]);
 useEffect(()=>{if(reduceMotion||dataSaver)setPlaying(false);},[reduceMotion,dataSaver]);
 const current=()=>alive.current&&Boolean(owner?.isCurrent()&&activity.isCurrent());
 async function load(){
  if(!current()||busy)return;const abort=new AbortController();controller.current=abort;setBusy(true);setError(false);
  const result=await resolveGif(providerId,{signal:abort.signal,isCurrent:current});
  if(abort.signal.aborted||!current())return;setBusy(false);
  if(result.ok){setItem(result.data);setPlaying(!reduceMotion&&!dataSaver);}else setError(true);
 }
 const button=(label:string,action:()=>void)=><Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled:busy}} disabled={busy} onPress={()=>{if(current())action();}} style={({pressed})=>[{minHeight:44,justifyContent:'center',alignSelf:'flex-start',paddingHorizontal:18,borderRadius:22,backgroundColor:'rgba(12,12,14,0.82)'},pressed&&pressedLook]}><Text style={{...say.button,color:'#fff'}}>{label}</Text></Pressable>;
 if(!activity.active||!owner?.isCurrent()||!validGifId(providerId))return <Text style={[textStyle,{padding:16}]}>GIF unavailable</Text>;
 // No recipient contacts a provider merely because a sender posted an id.
 if(!item)return <View style={[style,{alignItems:'center',justifyContent:'center',gap:10,paddingHorizontal:16}]}><Text style={textStyle}>{busy?'Loading GIF…':error?'GIF unavailable. Try again.':'Load this GIF from GIPHY.'}</Text>{button(error?'Retry GIF':'Load GIF',()=>void load())}</View>;
 const uri=playing?item.url:item.stillUrl;
 return <View>{!full&&<Pressable accessibilityRole="button" accessibilityLabel="View GIF full screen" accessibilityValue={spokenValue(item.title)} style={style} onPress={()=>{if(current())setFull(true);}}><Image source={{uri}} cachePolicy="none" contentFit="contain" style={StyleSheet.absoluteFill} accessibilityLabel={item.title}/></Pressable>}
 <View style={{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:8,paddingHorizontal:14,paddingTop:10}}>{button(playing?'Pause GIF':'Play GIF',()=>setPlaying(!playing))}<GiphyAttribution/></View>
 <Modal visible={full} animationType="fade" onRequestClose={()=>setFull(false)}><ClockRoom ground="#000" /><View style={{flex:1,backgroundColor:'#000',paddingBottom:35}}><Pressable accessibilityRole="button" accessibilityLabel="Close full-screen GIF" onPress={()=>setFull(false)} style={{minHeight:48,padding:16}}><Text style={{color:'#fff'}}>Close</Text></Pressable><Image source={{uri}} cachePolicy="none" contentFit="contain" style={{flex:1}} accessible accessibilityLabel={item.title||'GIF'}/><Pressable accessibilityRole="button" accessibilityLabel={playing?'Pause GIF':'Play GIF'} onPress={()=>{if(current())setPlaying(!playing);}} style={{minHeight:48,padding:16}}><Text style={{color:'#fff'}}>{playing?'Pause GIF':'Play GIF'}</Text></Pressable><GiphyAttribution/></View></Modal></View>;
}
