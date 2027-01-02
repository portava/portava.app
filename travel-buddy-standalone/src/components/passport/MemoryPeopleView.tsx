import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { Modal } from '../ui/Modal.tsx'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { useFocusEffect, useRouter } from 'expo-router';
import { ArrowRight, RefreshCw } from 'lucide-react-native';
import { useSession } from '../../context/SessionContext.tsx';
import { capturePostDestinationOwner, listPostDestinationMemories } from '../../services/postDestinations.ts';
import type { MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { loadPassportPeople, setPassportMemorySource, type PeopleMemory } from '../../services/passportMemoryPeople.ts';
import type { Memory } from '../../services/memories.ts';
import { brand, corner, voice } from '../../theme/brand.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { primaryIdentityText } from '../../lib/displayIdentity.ts';

export function MemoryPeopleView() {
  const {userId}=useSession();
  return userId ? <OwnerPeople key={userId} ownerId={userId}/> : <Text style={s.description}>Sign in to view People.</Text>;
}
function OwnerPeople({ownerId}:{ownerId:string}) {
  const router=useRouter();
  const owner=useRef<MessagingOwnerRequest|null>(null);
  const [page,setPage]=useState<{request:MessagingOwnerRequest;rows:PeopleMemory[]}|null>(null);
  const rows=page?.rows??[];
  const hasCurrentPage=()=>page!==null && owner.current===page.request && page.request.isCurrent();
  const [loading,setLoading]=useState(true), [error,setError]=useState<string|null>(null);
  const [editing,setEditing]=useState<PeopleMemory|null>(null);
  const refresh=useCallback(async()=>{
    owner.current?.invalidate();const request=capturePostDestinationOwner();owner.current=request;
    setPage(null);setEditing(null);setError(null);setLoading(true);
    if(!request||request.ownerId!==ownerId){setError('Sign in again to view People.');setLoading(false);return;}
    const result=await loadPassportPeople(request);
    if(owner.current!==request||!request.isCurrent())return;
    setLoading(false);if(result.ok)setPage({request,rows:result.data});else setError(errorCopy(result.message, 'The people in your Memories could not be loaded.'));
  },[ownerId]);
  useFocusEffect(useCallback(()=>{
    void refresh();
    const sub=AppState.addEventListener('change',state=>{
      if(state==='active')void refresh();else{owner.current?.invalidate();setPage(null);setEditing(null);}
    });
    return ()=>{sub.remove();owner.current?.invalidate();owner.current=null;setPage(null);setEditing(null);};
  },[refresh]));
  const groups=new Map<string,{label:string;memories:PeopleMemory[]}>();
  for(const row of rows)if(row.people.state==='ready')for(const person of row.people.participants){
    const group=groups.get(person.userId)??{label:primaryIdentityText(person,'Traveler'),memories:[]};
    group.memories.push(row);groups.set(person.userId,group);
  }
  return <View style={s.wrap} testID="memories-view-people-list">
    <Text style={s.description}>People from albums you choose to link. Each person’s current sharing settings apply.</Text>
    {loading&&<ActivityIndicator accessible accessibilityLabel="Loading people" color={brand.ink}/>}
    {error&&<Text accessibilityRole="alert" style={s.wrong}>{error}</Text>}
    <Pressable accessibilityRole="button" style={({pressed})=>[s.pill,pressed&&s.pressed]} onPress={()=>void refresh()}><RefreshCw size={18} strokeWidth={2.3} color={brand.ink}/><Text style={s.pillText}>Refresh people</Text></Pressable>
    {[...groups].map(([id,group])=><View key={id} style={[s.section,s.person]}>
      <Text style={[s.heading,s.onInk]}>{group.label}</Text>
      {group.memories.map(row=><Pressable key={row.id} accessibilityRole="button" style={({pressed})=>[s.row,pressed&&s.pressed]} onPress={()=>{if(row.people.state==='ready'&&hasCurrentPage())router.push(`/memory/${row.people.resolvedSourceId}` as never);}}><Text style={[s.rowText,s.onInk]}>{row.title??'Untitled memory'}</Text><ArrowRight size={20} strokeWidth={2.3} color={brand.accent}/></Pressable>)}
    </View>)}
    {!loading&&!error&&groups.size===0&&rows.some(r=>r.people.state==='ready')&&rows.every(r=>r.people.state!=='unavailable')&&<Text style={s.words}>No visible people in your linked albums.</Text>}
    {rows.map(row=><View key={row.id} style={s.section}>
      <Text style={s.heading}>{row.title??'Untitled memory'}</Text>
      <Text style={s.words}>{row.people.state==='unlinked'?'No album linked.':row.people.state==='unavailable'?'People are unavailable for this memory.':row.people.anonymousCount>0?`${row.people.anonymousCount} additional people are private.`:'Linked album'}</Text>
      {(row.people.state!=='unavailable'||row.people.sourceId)&&<Pressable accessibilityRole="button" accessibilityLabel={`Choose album for ${row.title??'memory'}`} accessibilityValue={spokenValue(row.people.state!=='unlinked'&&'Change linked album')} style={({pressed})=>[s.pill,s.pillPaper,pressed&&s.pressed]} onPress={()=>{if(hasCurrentPage())setEditing(row);}}><Text style={s.pillText}>{row.people.state==='unlinked'?'Link an album':'Change linked album'}</Text></Pressable>}
    </View>)}
    {editing&&owner.current?.isCurrent()&&<SourcePicker key={editing.id} row={editing} owner={owner.current} onClose={()=>void refresh()} onChanged={()=>void refresh()}/>}
  </View>;
}
function SourcePicker({row,owner,onClose,onChanged}:{row:PeopleMemory;owner:MessagingOwnerRequest;onClose:()=>void;onChanged:()=>void}) {
  const [albums,setAlbums]=useState<Memory[]>([]), [cursor,setCursor]=useState<string|null>(null);
  const [loading,setLoading]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState<string|null>(null);
  const busy=useRef(false),alive=useRef(true);
  const load=useCallback(async(after?:string|null)=>{
    if(!owner.isCurrent()||busy.current)return;busy.current=true;setLoading(true);setError(null);
    const result=await listPostDestinationMemories(owner,after);
    busy.current=false;if(!alive.current||!owner.isCurrent())return;setLoading(false);
    if(result.ok){setAlbums(prev=>[...new Map([...(after?prev:[]),...result.data.memories].map(m=>[m.id,m])).values()]);setCursor(result.data.nextCursor);}else setError(errorCopy(result.message, 'Your Memories could not be loaded.'));
  },[owner]);
  React.useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;};},[load]);
  const save=async(memoryId:string|null)=>{
    if(!owner.isCurrent()||busy.current)return;busy.current=true;setSaving(true);setError(null);
    const expected=row.people.state==='unlinked'?null:row.people.sourceId;
    if(expected===undefined){busy.current=false;setSaving(false);setError('Refresh this memory before linking an album.');return;}
    const result=await setPassportMemorySource(owner,row.id,memoryId,expected);
    if(!alive.current||!owner.isCurrent())return;
    if(result.ok){onChanged();return;}
    // Keep writes disabled after an uncertain outcome. Closing and refreshing
    // re-reads the actual association before any new command can be attempted.
    setError(errorCopy(result.message, 'The album could not be linked. Refresh before trying again.'));setSaving(false);
  };
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
    <ScrollView contentContainerStyle={s.sheet}>
      <Text style={s.title} accessibilityRole="header">Link an album</Text><Text style={s.words}>This changes your private People view. It does not add people or change either memory’s audience.</Text>
      {albums.map(album=><Pressable key={album.id} accessibilityRole="button" disabled={loading||saving||busy.current} onPress={()=>void save(album.id)} style={({pressed})=>[s.section,s.album,pressed&&s.pressed]}><Text style={s.rowText}>{album.title||'Untitled album'}</Text></Pressable>)}
      {loading&&<ActivityIndicator accessible accessibilityLabel="Loading albums" color={brand.ink}/>}
      {cursor&&!loading&&<Pressable accessibilityRole="button" style={({pressed})=>[s.pill,pressed&&s.pressed]} onPress={()=>void load(cursor)}><Text style={s.pillText}>Load more albums</Text></Pressable>}
      {row.people.state!=='unlinked'&&<Pressable accessibilityRole="button" disabled={loading||saving||busy.current} style={({pressed})=>[s.pill,pressed&&s.pressed]} onPress={()=>void save(null)}><Text style={s.pillText}>Unlink album</Text></Pressable>}
      {saving&&<ActivityIndicator accessible accessibilityLabel="Saving link" color={brand.ink}/>}
      {error&&<Text accessibilityRole="alert" style={s.wrong}>{error}</Text>}
      <Pressable accessibilityRole="button" style={({pressed})=>[s.pill,s.close,pressed&&s.pressed]} onPress={onClose}><Text style={[s.pillText,s.onInk]}>Close</Text></Pressable>
    </ScrollView>
  </Modal>;
}
const s=StyleSheet.create({
  pressed:{opacity:0.92,transform:[{scale:0.975}]},
  wrap:{gap:14,paddingBottom:32},
  sheet:{padding:20,paddingBottom:40,gap:14},
  title:{...voice.section,fontSize:32,lineHeight:36,letterSpacing:-1.2,fontWeight:'900',color:brand.ink},
  description:{fontSize:16,lineHeight:23,letterSpacing:-0.25,color:brand.ink,marginHorizontal:4},
  words:{fontSize:16,lineHeight:22,letterSpacing:-0.25,color:brand.ink},
  wrong:{fontSize:16,lineHeight:22,fontWeight:'600',letterSpacing:-0.25,color:'#B3261E'},
  section:{gap:12,padding:20,borderRadius:corner.tile,backgroundColor:brand.soft},
  person:{backgroundColor:brand.ink,gap:4},
  album:{minHeight:60,justifyContent:'center'},
  onInk:{color:brand.paper},
  heading:{...voice.card,color:brand.ink},
  row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12,minHeight:48},
  rowText:{...voice.button,fontSize:17,lineHeight:22,color:brand.ink,flexShrink:1},
  pill:{flexDirection:'row',alignItems:'center',justifyContent:'center',alignSelf:'flex-start',gap:8,minHeight:48,paddingHorizontal:20,borderRadius:24,backgroundColor:brand.soft},
  pillPaper:{backgroundColor:brand.paper},
  close:{alignSelf:'stretch',minHeight:54,borderRadius:27,backgroundColor:brand.ink},
  pillText:{...voice.button,color:brand.ink},
});
