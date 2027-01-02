import React, {useCallback,useEffect,useRef,useState} from 'react';
import {ActivityIndicator,Text} from 'react-native';
import {Link2,RefreshCw} from 'lucide-react-native';
import {AdminActions,AdminButton,AdminEmpty,AdminField,AdminNotice,AdminRecord,AdminScroll,StatusWord,adminLook,type AdminTone} from './AdminKit.tsx';
import {useSession} from '../../context/SessionContext.tsx';
import {getMemoryMediaBindings,reconcileMemoryMediaReference,type MemoryMediaBindingReview} from '../../services/adminMedia.ts';
import {brand} from '../../theme/brand.ts'; import { staffErrorCopy } from '../../lib/errorCopy.ts';

const labels:Record<MemoryMediaBindingReview['status'],string>={candidate:'Matching original found',external_reference:'External photo link',unsupported_reference:'Link needs investigation',missing_source:'Original not found',ambiguous_source:'Multiple originals found',owner_mismatch:'Ownership does not match',unavailable:'Source unavailable'};
const tones:Record<MemoryMediaBindingReview['status'],AdminTone>={candidate:'good',external_reference:'off',unsupported_reference:'wait',missing_source:'bad',ambiguous_source:'wait',owner_mismatch:'bad',unavailable:'off'};

export function MemoryMediaBindingsPanel() {
 const {userId}=useSession();
 const [items,setItems]=useState<MemoryMediaBindingReview[]>([]),[next,setNext]=useState<string|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[message,setMessage]=useState<string|null>(null);
 const [reasons,setReasons]=useState<Record<string,string>>({}),[refreshRequired,setRefreshRequired]=useState(false),[loaded,setLoaded]=useState(false);
 const epoch=useRef(0),pending=useRef(false),identity=useRef(userId);identity.current=userId;
 const load=useCallback(async(after?:string)=>{
  if(pending.current||!userId)return;
  const run=++epoch.current;pending.current=true;setBusy(true);setError(null);setMessage(null);
  try {
   const result=await getMemoryMediaBindings(after);
   if(run!==epoch.current||identity.current!==userId)return;
   if(!result.ok)throw new Error(result.error);
   if(!Array.isArray(result.data?.items)||!(result.data.nextCursor===null||typeof result.data.nextCursor==='string')
     ||result.data.items.some(item=>!item||!Object.hasOwn(labels,item.status)||typeof item.itemId!=='string'||typeof item.reviewedUrlHash!=='string'))throw new Error('The review response could not be verified.');
   setItems(result.data.items);setNext(result.data.nextCursor);setReasons({});setRefreshRequired(false);setLoaded(true);
  }catch(e){if(run===epoch.current&&identity.current===userId){setError(staffErrorCopy(e, 'References could not be loaded.'));setRefreshRequired(true);}}
  finally{if(run===epoch.current){pending.current=false;setBusy(false);}}
 },[userId]);
 useEffect(()=>{
  pending.current=false;setItems([]);setNext(null);setReasons({});setError(null);setMessage(null);setLoaded(false);setRefreshRequired(true);void load();
  return()=>{epoch.current++;pending.current=false;};
 },[load]);
 async function reconcile(item:MemoryMediaBindingReview){
  const reason=(reasons[item.itemId]??'').trim();
  if(pending.current||refreshRequired||!userId||!reason||!item.assetId||item.status!=='candidate')return;
  const run=++epoch.current;pending.current=true;setBusy(true);setError(null);setMessage(null);
  try{
   const result=await reconcileMemoryMediaReference(item,reason);
   if(run!==epoch.current||identity.current!==userId)return;
   if(!result.ok)throw new Error(result.error);
   if(result.data?.ok!==true||result.data.itemId!==item.itemId||result.data.assetId!==item.assetId)throw new Error('The result could not be confirmed.');
   setItems(current=>current.filter(row=>row.itemId!==item.itemId));setMessage('Original linked. The Memory’s visibility is unchanged.');
  }catch(e){if(run===epoch.current&&identity.current===userId){setError(`${staffErrorCopy(e, 'The result could not be confirmed.')} Refresh the review before another action.`);setRefreshRequired(true);}}
  finally{if(run===epoch.current){pending.current=false;setBusy(false);}}
 }
 if(!userId)return null;
 return <AdminScroll>
  <Text accessibilityRole="header" style={adminLook.title}>Memory originals</Text>
  <Text style={adminLook.body}>Review older photo links before recovery. Linking an original preserves the Memory’s privacy and does not publish or restore the photo.</Text>
  <AdminActions><AdminButton label="Refresh review" accessibilityLabel="Refresh Memory references" icon={RefreshCw} disabled={busy} onPress={()=>void load()}/></AdminActions>
  {busy&&<ActivityIndicator accessible accessibilityLabel="Loading Memory references" color={brand.ink}/>}
  {error&&<AdminNotice tone="bad"><Text accessibilityRole="alert" style={adminLook.error} testID="memory-bindings-error">{error}</Text></AdminNotice>}
  {message&&<AdminNotice tone="good"><Text accessibilityRole="alert" style={adminLook.good}>{message}</Text></AdminNotice>}
  {loaded&&!error&&!items.length&&<AdminEmpty message="No unlinked references on this page." testID="memory-bindings-empty"/>}
  {items.map(item=><AdminRecord key={item.itemId} title={item.memoryTitle||'Untitled Memory'} status={<StatusWord tone={tones[item.status]} label={labels[item.status]}/>}>
   {item.source&&<Text selectable style={adminLook.code}>{item.source.bucket}/{item.source.path}</Text>}
   {item.status==='candidate'&&item.assetId&&<>
    <AdminField label="Reason" accessibilityLabel={`Reason for ${item.itemId}`} placeholder="Reason for linking this original" value={reasons[item.itemId]??''} onChangeText={value=>setReasons(current=>({...current,[item.itemId]:value}))} editable={!busy&&!refreshRequired} maxLength={1000}/>
    <AdminActions><AdminButton label="Link reviewed original" accessibilityLabel={`Link original for ${item.itemId}`} icon={Link2} tone="primary" disabled={busy||refreshRequired||!(reasons[item.itemId]??'').trim()} onPress={()=>void reconcile(item)}/></AdminActions>
   </>}
  </AdminRecord>)}
  {next&&<AdminActions><AdminButton label="Next page" disabled={busy||refreshRequired} onPress={()=>void load(next)}/></AdminActions>}
  <Text style={adminLook.meta}>Refresh starts a new review of current records. New or changed references may appear on an earlier page.</Text>
 </AdminScroll>;
}
