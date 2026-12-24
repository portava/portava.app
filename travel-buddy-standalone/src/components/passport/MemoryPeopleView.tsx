import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSession } from '../../context/SessionContext.tsx';
import { capturePostDestinationOwner, listPostDestinationMemories } from '../../services/postDestinations.ts';
import type { MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { loadPassportPeople, setPassportMemorySource, type PeopleMemory } from '../../services/passportMemoryPeople.ts';
import type { Memory } from '../../services/memories.ts';
import { color, space, radius } from '../../theme/tokens.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { tr } from '../../i18n/index.ts';

export function MemoryPeopleView() {
  const {userId}=useSession();
  return userId ? <OwnerPeople key={userId} ownerId={userId}/> : <Text>{tr('circle.signViewPeople')}</Text>;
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
    if(!request||request.ownerId!==ownerId){setError(tr('circle.signAgainViewPeople'));setLoading(false);return;}
    const result=await loadPassportPeople(request);
    if(owner.current!==request||!request.isCurrent())return;
    setLoading(false);if(result.ok)setPage({request,rows:result.data});else setError(errorCopy(result.message, tr('circle.thePeopleMemoriesCouldNotLoaded')));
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
    const group=groups.get(person.userId)??{label:person.name??person.handle??tr('circle.traveller'),memories:[]};
    group.memories.push(row);groups.set(person.userId,group);
  }
  return <View style={s.wrap} testID="memories-view-people-list">
    <Text style={s.description}>{tr('circle.peopleFromAlbumsChooseLinkEachPersons')}</Text>
    {loading&&<ActivityIndicator accessibilityLabel={tr('circle.loadingPeople')}/>}
    {error&&<Text accessibilityRole="alert">{error}</Text>}
    <Pressable accessibilityRole="button" onPress={()=>void refresh()}><Text style={s.link}>{tr('circle.refreshPeople')}</Text></Pressable>
    {[...groups].map(([id,group])=><View key={id} style={s.section}>
      <Text style={s.heading}>{group.label}</Text>
      {group.memories.map(row=><Pressable key={row.id} accessibilityRole="button" onPress={()=>{if(row.people.state==='ready'&&hasCurrentPage())router.push(`/memory/${row.people.resolvedSourceId}` as never);}}><Text style={s.link}>{row.title??tr('circle.untitledMemory')}</Text></Pressable>)}
    </View>)}
    {!loading&&!error&&groups.size===0&&rows.some(r=>r.people.state==='ready')&&rows.every(r=>r.people.state!=='unavailable')&&<Text>{tr('circle.noVisiblePeopleLinkedAlbums')}</Text>}
    {rows.map(row=><View key={row.id} style={s.section}>
      <Text style={s.heading}>{row.title??tr('circle.untitledMemory')}</Text>
      <Text>{row.people.state==='unlinked'?tr('circle.noAlbumLinked'):row.people.state==='unavailable'?tr('circle.peopleUnavailableMemory'):row.people.anonymousCount>0?tr('circle.additionalPeopleArePrivate', { count: row.people.anonymousCount }):tr('circle.linkedAlbum')}</Text>
      {(row.people.state!=='unavailable'||row.people.sourceId)&&<Pressable accessibilityRole="button" accessibilityLabel={row.title===null?tr('circle.chooseAlbumForMemory'):tr('circle.chooseAlbumFor', { title: row.title })} onPress={()=>{if(hasCurrentPage())setEditing(row);}}><Text style={s.link}>{row.people.state==='unlinked'?tr('circle.linkAnAlbum'):tr('circle.changeLinkedAlbum')}</Text></Pressable>}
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
    if(result.ok){setAlbums(prev=>[...new Map([...(after?prev:[]),...result.data.memories].map(m=>[m.id,m])).values()]);setCursor(result.data.nextCursor);}else setError(errorCopy(result.message, tr('circle.yourMemoriesCouldNotLoaded')));
  },[owner]);
  React.useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;};},[load]);
  const save=async(memoryId:string|null)=>{
    if(!owner.isCurrent()||busy.current)return;busy.current=true;setSaving(true);setError(null);
    const expected=row.people.state==='unlinked'?null:row.people.sourceId;
    if(expected===undefined){busy.current=false;setSaving(false);setError(tr('circle.refreshMemoryBeforeLinkingAlbum'));return;}
    const result=await setPassportMemorySource(owner,row.id,memoryId,expected);
    if(!alive.current||!owner.isCurrent())return;
    if(result.ok){onChanged();return;}
    // Keep writes disabled after an uncertain outcome. Closing and refreshing
    // re-reads the actual association before any new command can be attempted.
    setError(errorCopy(result.message, tr('circle.theAlbumCouldNotLinkedRefreshBefore')));setSaving(false);
  };
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
    <ScrollView contentContainerStyle={s.wrap}>
      <Text style={s.heading}>{tr('circle.linkAnAlbum')}</Text><Text>{tr('circle.thisChangesPrivatePeopleViewDoesNot')}</Text>
      {albums.map(album=><Pressable key={album.id} accessibilityRole="button" disabled={loading||saving||busy.current} onPress={()=>void save(album.id)} style={s.section}><Text>{album.title||tr('circle.untitledAlbum')}</Text></Pressable>)}
      {loading&&<ActivityIndicator accessibilityLabel={tr('circle.loadingAlbums')}/>}
      {cursor&&!loading&&<Pressable accessibilityRole="button" onPress={()=>void load(cursor)}><Text style={s.link}>{tr('circle.loadMoreAlbums')}</Text></Pressable>}
      {row.people.state!=='unlinked'&&<Pressable accessibilityRole="button" disabled={loading||saving||busy.current} onPress={()=>void save(null)}><Text style={s.link}>{tr('circle.unlinkAlbum')}</Text></Pressable>}
      {saving&&<ActivityIndicator accessibilityLabel={tr('circle.savingLink')}/>}
      {error&&<Text accessibilityRole="alert">{error}</Text>}
      <Pressable accessibilityRole="button" onPress={onClose}><Text style={s.link}>{tr('common.close')}</Text></Pressable>
    </ScrollView>
  </Modal>;
}
const s=StyleSheet.create({wrap:{padding:space.md,gap:space.md},section:{gap:space.sm,padding:space.md,borderWidth:1,borderColor:color.haze,borderRadius:radius.md},heading:{fontSize:17,fontWeight:'600',color:color.ink},description:{color:color.mute,lineHeight:20},link:{color:color.ink,textDecorationLine:'underline',paddingVertical:8}});
