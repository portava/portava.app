import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Pressable,ScrollView,Text,TextInput,View} from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import {Image} from 'expo-image';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {useMediaSurfaceActivity} from '../../../hooks/useMediaSurfaceActivity.ts';
import {captureMessagingLogin,captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';import {showAlert} from '../../../lib/showAlert.ts';
import {useTelegraphPalette,useTelegraphStyles} from '../theme/telegraphTheme.ts';import {makeSheetLook,pressedLook,say} from '../ui/look.ts';import {RoundButton} from '../ui/RoundButton.tsx';import {X} from 'lucide-react-native';import {KeyboardSafeScrollView} from '../../../components/ui/KeyboardSafeView.tsx';
import {sendTypedMessage} from '../kinds/kindsApi.ts';import {alreadyThere} from '../kinds/otherShares.ts';
import {keptBack,UNCONFIRMED} from '../sharing/sendSharedCard.ts';
import {gifProviderKey,searchGifs,type GifPage,type GifItem} from './giphyApi.ts';
import {GiphyAttribution} from './GiphyAttribution.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
interface Props {visible:boolean;threadId:string;/** What the open chat was told; when it does not know, the server is asked before the GIF is sent. */encrypted?:boolean|null;onClose:()=>void;onSent:()=>void;/** The GIF may be in the chat although no answer said so: read the chat again. */onUnconfirmed?:()=>void}
export function GifPickerSheet(props:Props){const scope=usePrivateSurfaceKey();return props.visible?<OwnedPicker key={`${scope}:${props.threadId}`} {...props}/>:null;}
function OwnedPicker({visible,threadId,encrypted,onClose,onSent,onUnconfirmed}:Props){
 const p=useTelegraphPalette(),look=useTelegraphStyles(makeSheetLook),owner=useMemo(()=>captureMessagingOwnerRequest(),[]),login=useMemo(()=>captureMessagingLogin(),[]),controller=useRef<AbortController|null>(null),locked=useRef(false),alive=useRef(true);
 const [query,setQuery]=useState(''),[page,setPage]=useState<GifPage|null>(null),[selection,setSelection]=useState<GifItem|null>(null),[busy,setBusy]=useState(false),[sending,setSending]=useState(false),[error,setError]=useState(''),[searched,setSearched]=useState<string|null>(null);
 const activity=useMediaSurfaceActivity(()=>{controller.current?.abort();setPage(null);setSelection(null);setBusy(false);setSending(false);locked.current=false;});
 useEffect(()=>()=>{alive.current=false;controller.current?.abort();},[]);
 const current=()=>Boolean(alive.current&&owner?.isCurrent()&&activity.isCurrent());
 async function load(q:string|null,offset=0){
  if(!current()||locked.current)return;controller.current?.abort();const abort=new AbortController();controller.current=abort;setBusy(true);setError('');setSelection(null);setPage(null);setSearched(q);
  const result=await searchGifs(q,offset,{signal:abort.signal,isCurrent:current});
  if(abort.signal.aborted||!current())return;setBusy(false);
  if(result.ok)setPage(result.data);else if(result.error!=='cancelled')setError(result.error==='unconfigured'?'GIF search is not available right now.':'GIFs could not be loaded. Try again.');
 }
 async function send(){
  if(!selection||!current()||locked.current)return;locked.current=true;setSending(true);setError('');
  // A mute, a block or another app in front ends this picker, but not the login: the person who pressed Send still hears what became of it.
  const tell=(title:string,message:string)=>{if(current()){locked.current=false;setSending(false);setError(message);}else showAlert(title,message);};
  const kept=await keptBack(threadId,encrypted);
  if(!current()){if(login?.isCurrent())showAlert('Not sent','The GIF was not sent. Choose it again to send it.');return;}
  if(kept){locked.current=false;setSending(false);if('message' in kept)setError(kept.message);return;}
  const result=await sendTypedMessage(threadId,'GIF',{provider:'giphy',providerId:selection.id});
  if(!current()&&!login?.isCurrent())return;
  if(result.ok&&result.data.idempotentReplay){tell('Already in the chat',alreadyThere(result.data.createdAt));onSent();}
  else if(result.ok){locked.current=false;if(alive.current)setSending(false);onSent();onClose();}
  else if(result.unconfirmed){tell(UNCONFIRMED.title,UNCONFIRMED.message);onUnconfirmed?.();}
  else tell('Not sent',errorCopy(['network','unauthenticated'].includes(result.error)?'':result.message,'The GIF could not be sent. Try again.'));
 }
 const button=(label:string,onPress:()=>void,disabled=false,main=false)=><Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={({pressed})=>[main?look.main:{minHeight:44,justifyContent:'center',paddingHorizontal:16,borderRadius:22,backgroundColor:p.soft},disabled&&look.mainOff,pressed&&pressedLook]}><Text style={main?look.mainText:{...say.button,color:p.recvText}}>{label}</Text></Pressable>;
 return <Modal keepsText visible={visible&&activity.active&&Boolean(owner?.isCurrent())} transparent animationType="slide" onRequestClose={()=>{if(!sending)onClose();/* like the Close button */}}><KeyboardSafeScrollView style={{justifyContent:'flex-end',backgroundColor:look.overlay.backgroundColor}}><View style={[look.sheet,{paddingBottom:26,maxHeight:'85%',gap:12}]}><View style={[look.handle,{marginBottom:0}]}/>
 <View style={[look.head,{marginBottom:0}]}><Text accessibilityRole="header" style={look.title}>Choose a GIF</Text><RoundButton accessibilityLabel="Close GIF picker" onPress={onClose} disabled={sending}><X size={20} strokeWidth={2.3} color={p.recvText}/></RoundButton></View>
 {!gifProviderKey()?<Text style={look.note}>GIF search is not available right now.</Text>:<>
 <Text style={look.note}>Searches and image loads connect to GIPHY. Only the GIF you choose is shared with this conversation.</Text>
 <TextInput accessibilityLabel="Search GIFs" value={query} maxLength={50} onChangeText={value=>{controller.current?.abort();setBusy(false);setPage(null);setSelection(null);setQuery(value);}} placeholder="Search GIFs" placeholderTextColor={p.mute} style={look.field} onSubmitEditing={()=>void load(query)}/>
 <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>{button('Search',()=>void load(query),!query.trim()||sending)}{button('Browse popular GIFs',()=>void load(null),sending)}</View>
 {busy&&<Text accessibilityLiveRegion="polite" style={look.note}>Loading GIFs…</Text>}
 <ScrollView keyboardShouldPersistTaps="handled"><View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>{page?.items.map(item=><Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Select ${item.title}`} accessibilityState={{selected:selection?.id===item.id,disabled:sending}} disabled={sending} onPress={()=>setSelection(item)} style={{width:'48%',minHeight:100,borderRadius:16,overflow:'hidden',backgroundColor:p.soft,borderWidth:3,borderColor:selection?.id===item.id?p.main:p.soft}}><Image source={{uri:item.stillUrl}} cachePolicy="none" contentFit="contain" accessibilityLabel={item.title} style={{height:110,width:'100%'}}/></Pressable>)}</View>
 {page?.items.length===0&&<Text style={look.note}>No GIFs found. Try another search.</Text>}
 {page?.nextOffset!=null&&button('Next GIFs',()=>void load(searched,page.nextOffset!),sending)}
 </ScrollView>
 {selection&&<Text style={{...say.body,color:p.recvText}}>Selected: {selection.title}</Text>}{button(sending?'Sending GIF…':'Send selected GIF',()=>void send(),!selection||sending,true)}<GiphyAttribution/>
 </>}{Boolean(error)&&<View><Text accessibilityLiveRegion="polite" style={look.note}>{error}</Text>{!selection&&button('Retry GIF search',()=>void load(searched),sending)}</View>}
 </View></KeyboardSafeScrollView></Modal>;
}
