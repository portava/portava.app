import React, {useState} from 'react';
import {View,Text,Switch} from 'react-native';
import {router} from 'expo-router';
import {updateOffer,type BuddyCategory} from '../../services/rentABuddy.ts';
import {bookingErrorCopy,noReply} from '../../services/rentABuddyBookingErrors.ts';
import { SmallButton } from '../ui/SmallButton.tsx'; import { tr } from '../../i18n/index.ts';

/** The server validates live identity, payout readiness and trust before saving this declaration. */
export function LayoverSpecialistDeclaration({categories,onSaved}:{categories:BuddyCategory[];onSaved:()=>void}) {
 const [busy,setBusy]=useState(false),[failure,setFailure]=useState<string|null>(null);
 const enabled=categories.includes('layover');
 async function save(value:boolean){if(busy)return;setBusy(true);setFailure(null);try{const result=await updateOffer({categories:value?[...categories,'layover']:categories.filter(c=>c!=='layover')});if(result.ok||noReply(result))onSaved();/* reads the profile again: the switch shows what is saved */if(!result.ok)setFailure(result.error??'layover_specialist_checks_unavailable');}catch{setFailure('layover_specialist_checks_unavailable');}finally{setBusy(false);}}
 return <View style={{padding:16,gap:8}}><Text>{tr('layover.layoverSpecialist')}</Text><Text>{tr('layover.offerShortVisitsFitTravellersCertified')}</Text><Switch accessibilityLabel={tr('layover.offerLayoverSpecialistServices')} value={enabled} disabled={busy} onValueChange={save}/>{failure?<Text accessibilityRole="alert">{bookingErrorCopy(failure)}</Text>:null}{failure==='layover_identity_verification_required'?<SmallButton label={tr('layover.openIdentityVerification')} onPress={()=>router.push('/profile/verification' as never)}/>:null}</View>;
}
