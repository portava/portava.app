import React, {useState} from 'react';
import {View,Text} from 'react-native';
import {router} from 'expo-router';
import {updateOffer,type BuddyCategory} from '../../services/rentABuddy.ts';
import {bookingErrorCopy,noReply} from '../../services/rentABuddyBookingErrors.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { SettingsSwitch } from '../settings/SettingsUI.tsx';
import { lay } from './layoverKit.tsx';

/** The server validates live identity, payout readiness and trust before saving this declaration. */
export function LayoverSpecialistDeclaration({categories,onSaved}:{categories:BuddyCategory[];onSaved:()=>void}) {
 const [busy,setBusy]=useState(false),[failure,setFailure]=useState<string|null>(null);
 const enabled=categories.includes('layover');
 async function save(value:boolean){if(busy)return;setBusy(true);setFailure(null);try{const result=await updateOffer({categories:value?[...categories,'layover']:categories.filter(c=>c!=='layover')});if(result.ok||noReply(result))onSaved();/* reads the profile again: the switch shows what is saved */if(!result.ok)setFailure(result.error??'layover_specialist_checks_unavailable');}catch{setFailure('layover_specialist_checks_unavailable');}finally{setBusy(false);}}
 return <View style={lay.panel}><View style={lay.head}><Text style={lay.title}>Layover specialist</Text><SettingsSwitch accessibilityLabel="Offer layover specialist services" value={enabled} disabled={busy} onValueChange={save}/></View><Text style={lay.body}>Offer short visits that end before the traveler has to be back at the airport. You need a live identity check, an account that may offer this, and checked payout details.</Text>{failure?<Text accessibilityRole="alert" style={lay.warn}>{bookingErrorCopy(failure)}</Text>:null}{failure==='layover_identity_verification_required'?<SmallButton label="Open identity verification" onPress={()=>router.push('/profile/verification' as never)}/>:null}</View>;
}
