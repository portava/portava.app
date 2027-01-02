import React from 'react';
import {Pressable,StyleSheet,Text,View} from 'react-native';
import type {LayoverOverview,ReturnNowOutcome} from '../../services/layover.ts';
import type {SafeReturnAbortController} from './useSafeReturnAbort.ts';
import {Square,SquareCheck} from 'lucide-react-native';
import {brand} from '../../theme/brand.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import {lay} from './layoverKit.tsx';
export function LayoverBuddyAbortToggle({overview,controller}:{overview:LayoverOverview;controller:SafeReturnAbortController}){
 if(overview.buddyAbortNotice?.available!==true||!controller.setTellBuddy)return null;
 return <Pressable testID="abort-tell-buddy-toggle" accessibilityRole="checkbox" accessibilityLabel="Tell my booked Buddy I'm heading back to the airport" accessibilityHint="They will see only that their booked traveler is heading back to the airport." accessibilityState={{checked:controller.tellBuddy===true,disabled:controller.busy}} {...webState({ checked:controller.tellBuddy===true }, 'checkbox')} disabled={controller.busy} onPress={()=>controller.setTellBuddy?.(!controller.tellBuddy)} style={styles.row}>
  {controller.tellBuddy?<SquareCheck size={26} strokeWidth={2.2} color={brand.ink} />:<Square size={26} strokeWidth={2} color="#5D5D64" />}
  <View style={styles.text}><Text style={lay.lead}>Tell my booked Buddy I'm heading back</Text><Text style={lay.quiet}>They will see only that their booked traveler is heading back to the airport.</Text></View>
 </Pressable>;
}
export function BuddyAbortNotice({outcome,back=false}:{outcome:ReturnNowOutcome|null;/** They reported being back at the airport since. */back?:boolean}){
 const result=outcome?.kind==='ok'?outcome.result:outcome?.kind==='partial'?outcome:null;
 if(!result||result.buddyNotifyUnavailableReason===undefined||result.buddyNotifyUnavailableReason==='not_requested'||result.buddyNotifyUnavailableReason==='buddy_notify_not_enabled')return null;
 const count=result.buddyNotifiedCount??0,nobody=count===0&&result.buddyNotifyUnavailableReason==='no_buddy_to_tell';if(nobody&&back)return null; // no booking that is on now: nobody waits for a word
 const text=count>0?`${count===1?'Your booked Buddy was':`${count} booked Buddies were`} told in the app that you ${back?'were':'are'} heading back.${result.buddyNotifyUnavailableReason?' We could not confirm that everybody was reached.':''}`:back?`${result.buddyNotifyUnavailableReason==='notify_timed_out'?'We could not confirm whether your booked Buddy was told that you were heading back.':'Your booked Buddy was not told that you were heading back.'} Let them know yourself that you are at the airport.`:result.buddyNotifyUnavailableReason==='notify_timed_out'?'We could not confirm in time whether your booked Buddy was told.':nobody?'We found no booked Buddy to tell.':'Your booked Buddy could not be told.';
 return <View><Text testID="abort-buddy-notice" style={lay.quiet}>{text}</Text></View>;
}
const styles=StyleSheet.create({row:{flexDirection:'row',alignItems:'flex-start',gap:12,minHeight:44},text:{flex:1,gap:2}});
