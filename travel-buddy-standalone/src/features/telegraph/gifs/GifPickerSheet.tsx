import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Modal,Pressable,ScrollView,Text,TextInput,View} from 'react-native';
import {Image} from 'expo-image';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {useMediaSurfaceActivity} from '../../../hooks/useMediaSurfaceActivity.ts';
import {captureMessagingLogin,captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';import {showAlert} from '../../../lib/showAlert.ts';
import {useTelegraphPalette} from '../theme/telegraphTheme.ts';import {KeyboardSafeScrollView} from '../../../components/ui/KeyboardSafeView.tsx';
import {sendTypedMessage} from '../kinds/kindsApi.ts';import {alreadyThere} from '../kinds/otherShares.ts';
import {keptBack,UNCONFIRMED} from '../sharing/sendSharedCard.ts';
import {gifProviderKey,searchGifs,type GifPage,type GifItem} from './giphyApi.ts';
import {GiphyAttribution} from './GiphyAttribution.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts';
interface Props {visible:boolean;threadId:string;/** What the open chat was told; when it does not know, the server is asked before the GIF is sent. */encrypted?:boolean|null;onClose:()=>void;onSent:()=>void;/** The GIF may be in the chat although no answer said so: read the chat again. */onUnconfirmed?:()=>void}
export function GifPickerSheet(props:Props){const scope=usePrivateSurfaceKey();return props.visible?<OwnedPicker key={`${scope}:${props.threadId}`} {...props}/>:null;}
function OwnedPicker({visible,threadId,encrypted,onClose,onSent,onUnconfirmed}:Props){
 const p=useTelegraphPalette(),owner=useMemo(()=>captureMessagingOwnerRequest(),[]),login=useMemo(()=>captureMessagingLogin(),[]),controller=useRef<AbortController|null>(null),locked=useRef(false),alive=useRef(true);
 const [query,setQuery]=useState(''),[page,setPage]=useState<GifPage|null>(null),[selection,setSelection]=useState<GifItem|null>(null),[busy,setBusy]=useState(false),[sending,setSending]=useState(false),[error,setError]=useState(''),[searched,setSearched]=useState<string|null>(null);
 const activity=useMediaSurfaceActivity(()=>{controller.current?.abort();setPage(null);setSelection(null);setBusy(false);setSending(false);locked.current=false;});
 useEffect(()=>()=>{alive.current=false;controller.current?.abort();},[]);
 const current=()=>Boolean(alive.current&&owner?.isCurrent()&&activity.isCurrent());
 async function load(q:string|null,offset=0){
  if(!current()||locked.current)return;controller.current?.abort();const abort=new AbortController();controller.current=abort;setBusy(true);setError('');setSelection(null);setPage(null);setSearched(q);
  const result=await searchGifs(q,offset,{signal:abort.signal,isCurrent:current});
  if(abort.signal.aborted||!current())return;setBusy(false);
  if(result.ok)setPage(result.data);else if(result.error!=='cancelled')setError(result.error==='unconfigured'?tr('telegraph.gifSearchNotAvailableRightNow'):tr('telegraph.gifsCouldNotLoadedTryAgain'));
 }
 async function send(){
  if(!selection||!current()||locked.current)return;locked.current=true;setSending(true);setError('');
  // A mute, a block or another app in front ends this picker, but not the login: the person who pressed Send still hears what became of it.
  const tell=(title:string,message:string)=>{if(current()){locked.current=false;setSending(false);setError(message);}else showAlert(title,message);};
  const kept=await keptBack(threadId,encrypted);
  if(!current()){if(login?.isCurrent())showAlert(tr('telegraph.notSent2'),tr('telegraph.theGifNotSentChooseAgainSend'));return;}
  if(kept){locked.current=false;setSending(false);if('message' in kept)setError(kept.message);return;}
  const result=await sendTypedMessage(threadId,'GIF',{provider:'giphy',providerId:selection.id});
  if(!current()&&!login?.isCurrent())return;
  if(result.ok&&result.data.idempotentReplay){tell(tr('telegraph.alreadyInTheChat'),alreadyThere(result.data.createdAt));onSent();}
  else if(result.ok){locked.current=false;if(alive.current)setSending(false);onSent();onClose();}
  else if(result.unconfirmed){tell(UNCONFIRMED.title,UNCONFIRMED.message);onUnconfirmed?.();}
  else tell(tr('telegraph.notSent2'),errorCopy(['network','unauthenticated'].includes(result.error)?'':result.message,tr('telegraph.theGifCouldNotSentTryAgain')));
 }
 const button=(label:string,onPress:()=>void,disabled=false)=><Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={{minHeight:44,justifyContent:'center',padding:10}}><Text style={{color:p.recvText,fontWeight:'600'}}>{label}</Text></Pressable>;
 return <Modal visible={visible&&activity.active&&Boolean(owner?.isCurrent())} transparent animationType="slide" onRequestClose={()=>{if(!sending)onClose();/* like the Close button */}}><KeyboardSafeScrollView style={{justifyContent:'flex-end',backgroundColor:'rgba(0,0,0,.35)'}}><View style={{backgroundColor:p.surface,padding:20,maxHeight:'85%',gap:8,borderTopLeftRadius:24,borderTopRightRadius:24}}>
 <Text accessibilityRole="header" style={{color:p.recvText,fontSize:22,fontWeight:'700'}}>{tr('telegraph.chooseAGif')}</Text>{button(tr('telegraph.closeGifPicker'),onClose,sending)}
 {!gifProviderKey()?<Text style={{color:p.mute}}>{tr('telegraph.gifSearchNotAvailableRightNow')}</Text>:<>
 <Text style={{color:p.mute}}>{tr('telegraph.searchesImageLoadsConnectGiphyOnlyGif')}</Text>
 <TextInput accessibilityLabel={tr('telegraph.searchGifs')} value={query} maxLength={50} onChangeText={value=>{controller.current?.abort();setBusy(false);setPage(null);setSelection(null);setQuery(value);}} placeholder={tr('telegraph.searchGifs')} placeholderTextColor={p.mute} style={{minHeight:44,color:p.recvText,borderWidth:1,borderColor:p.mute,borderRadius:12,padding:10}} onSubmitEditing={()=>void load(query)}/>
 <View style={{flexDirection:'row'}}>{button(tr('common.search'),()=>void load(query),!query.trim()||sending)}{button(tr('telegraph.browsePopularGifs'),()=>void load(null),sending)}</View>
 {busy&&<Text accessibilityLiveRegion="polite" style={{color:p.mute}}>{tr('telegraph.loadingGifs')}</Text>}
 <ScrollView keyboardShouldPersistTaps="handled"><View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>{page?.items.map(item=><Pressable key={item.id} accessibilityRole="button" accessibilityLabel={tr('telegraph.select', { title: item.title })} accessibilityState={{selected:selection?.id===item.id,disabled:sending}} disabled={sending} onPress={()=>setSelection(item)} style={{width:'47%',minHeight:100,borderWidth:selection?.id===item.id?3:0,borderColor:p.operational}}><Image source={{uri:item.stillUrl}} cachePolicy="none" contentFit="contain" accessibilityLabel={item.title} style={{height:110,width:'100%'}}/></Pressable>)}</View>
 {page?.items.length===0&&<Text style={{color:p.mute}}>{tr('telegraph.noGifsFoundTryAnotherSearch')}</Text>}
 {page?.nextOffset!=null&&button(tr('telegraph.nextGifs'),()=>void load(searched,page.nextOffset!),sending)}
 </ScrollView>
 {selection&&<Text style={{color:p.recvText}}>{tr('telegraph.selected', { title: selection.title })}</Text>}{button(sending?tr('telegraph.sendingGif'):tr('telegraph.sendSelectedGif'),()=>void send(),!selection||sending)}<GiphyAttribution/>
 </>}{Boolean(error)&&<View><Text accessibilityLiveRegion="polite" style={{color:p.mute}}>{error}</Text>{!selection&&button(tr('telegraph.retryGifSearch'),()=>void load(searched),sending)}</View>}
 </View></KeyboardSafeScrollView></Modal>;
}
