import React from 'react';
import {Pressable,Text,View} from 'react-native';
import type {LayoverOverview,ReturnNowOutcome} from '../../services/layover.ts';
import type {SafeReturnAbortController} from './useSafeReturnAbort.ts';
import {color,space,type as t} from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';
export function LayoverBuddyAbortToggle({overview,controller}:{overview:LayoverOverview;controller:SafeReturnAbortController}){
 if(overview.buddyAbortNotice?.available!==true||!controller.setTellBuddy)return null;
 return <Pressable testID="abort-tell-buddy-toggle" accessibilityRole="checkbox" accessibilityLabel={tr('buddy.tellMyBookedBuddyImHeadingBack')} accessibilityState={{checked:controller.tellBuddy===true,disabled:controller.busy}} disabled={controller.busy} onPress={()=>controller.setTellBuddy?.(!controller.tellBuddy)} style={{marginTop:space.md}}><Text style={{...t.bodyStrong,color:color.ink}}>{tr('buddy.tellMyBookedBuddyImHeadingBack2', { value: controller.tellBuddy?'☑':'☐' })}</Text><Text style={{...t.small,color:color.mute}}>{tr('buddy.theyWillSeeOnlyTheirBookedTraveler')}</Text></Pressable>;
}
export function BuddyAbortNotice({outcome}:{outcome:ReturnNowOutcome|null}){
 const result=outcome?.kind==='ok'?outcome.result:outcome?.kind==='partial'?outcome:null;
 if(!result||result.buddyNotifyUnavailableReason===undefined||result.buddyNotifyUnavailableReason==='not_requested'||result.buddyNotifyUnavailableReason==='buddy_notify_not_enabled')return null;
 const count=result.buddyNotifiedCount??0;
 const text=count>0?(result.buddyNotifyUnavailableReason ? tr('buddy.bookedBuddiesHaveAppHeadingBackNotice', { count }) : tr('buddy.bookedBuddiesHaveAppHeadingBackNotice2', { count })):result.buddyNotifyUnavailableReason==='notify_timed_out'?tr('buddy.yourBuddyNoticeCouldNotConfirmedTime'):tr('buddy.yourBookedBuddyCouldNotNotified');
 return <View><Text testID="abort-buddy-notice" style={{...t.small,color:color.mute}}>{text}</Text></View>;
}
