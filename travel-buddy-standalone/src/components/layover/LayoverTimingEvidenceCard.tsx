import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { levelWord } from './layoverWords.ts'; import { formatSpan, tr } from '../../i18n/index.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
const labels={deplane:tr('layover.leaveThePlane'),arrival_immigration:tr('layover.arrivalImmigration'),baggage_claim:tr('layover.collectBaggage'),airport_exit:tr('layover.exitTheAirport'),outbound_transport:tr('layover.travelToTheExperience'),return_transport:tr('layover.travelBack'),security_reentry:tr('layover.securityAndReEntry'),baggage_recheck:tr('layover.recheckBaggage'),terminal_transfer:tr('layover.reachTerminalGate'),boarding_buffer:tr('layover.boardingAllowance'),contingency:tr('layover.contingency')};
const minutes=z.number().finite().min(0).max(20000),instant=z.string().refine(v=>Number.isFinite(Date.parse(v)));
const estimate=z.object({valueMinutes:minutes,p50Minutes:minutes,p75Minutes:minutes,p90Minutes:minutes,confidence:z.enum(['LOW','MEDIUM','HIGH']),sourceClass:z.literal('HISTORICAL'),observedAt:instant,expiresAt:instant,sourceRefs:z.array(z.string().max(1000)).max(30)}).refine(v=>v.p50Minutes<=v.p75Minutes&&v.p75Minutes<=v.p90Minutes);
const ladder=z.object({stageLadder:z.object({percentile:z.enum(['p50','p75','p90']),stages:z.array(z.object({stage:z.enum(Object.keys(labels) as [keyof typeof labels,...Array<keyof typeof labels>]),estimate:z.unknown()})).length(11)})});
const box={padding:space.md,borderRadius:radius.md,backgroundColor:color.paperRaised,gap:space.sm};
export function LayoverTimingEvidenceCard({estimates,nowMs}:{estimates:unknown;nowMs?:number}){
 const [open,setOpen]=useState(false),[clock,setClock]=useState(Date.now());useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),30000);return()=>clearInterval(timer);},[]);
 const parsed=ladder.safeParse(estimates);if(!parsed.success||new Set(parsed.data.stageLadder.stages.map(s=>s.stage)).size!==11)return null;
 const now=nowMs??clock;
 return <View style={box} testID="layover-timing-evidence"><Pressable accessibilityRole="button" accessibilityState={{expanded:open}} accessibilityLabel={tr('layover.timingEvidenceJourneyStage')} onPress={()=>setOpen(v=>!v)}><Text style={{...t.bodyStrong,color:color.ink}}>{tr('layover.timingEvidenceJourneyStage')}</Text></Pressable>{open&&<>
  <Text style={{...t.small,color:color.mute}}>{tr('layover.theReturnDeadlineKeepsExistingCautious')}</Text>
  {parsed.data.stageLadder.stages.map(s=>{const e=estimate.safeParse(s.estimate),fresh=e.success&&Date.parse(e.data.observedAt)<=now&&Date.parse(e.data.expiresAt)>now;return <View key={s.stage} style={{gap:space.xs}}><Text style={{...t.bodyStrong,color:color.ink}}>{labels[s.stage]}</Text>{fresh&&e.success?<><Text style={{...t.small,color:color.ink}}>{tr('layover.observedP50P75P90', { span: formatSpan(e.data.p50Minutes, 'minute', 'short'), span2: formatSpan(e.data.p75Minutes, 'minute', 'short'), span3: formatSpan(e.data.p90Minutes, 'minute', 'short') })}</Text><Text style={{...t.small,color:color.mute}}>{tr('layover.usesMinimumSafetyAllowanceConfidence', { percentile: parsed.data.stageLadder.percentile, confidence: levelWord(e.data.confidence), dateTime: dayTime(e.data.observedAt), dateTime2: dayTime(e.data.expiresAt) })}</Text>{e.data.sourceRefs.filter(ref=>ref.startsWith('https://')).map(ref=><Text key={ref} style={{...t.small,color:color.mute}}>{ref}</Text>)}</>:<Text style={{...t.small,color:color.mute}}>{tr('layover.noCurrentStageObservationsJourneyExisting')}</Text>}</View>;})}
 </>}</View>;
}
const commitment=z.object({interruptibility:z.enum(['interruptible','committed']),minimumCommitmentMinutes:minutes,exitDelayMinutes:minutes,expiresAt:instant});
export function LayoverActivityTimingNote({routing,nowMs=Date.now()}:{routing:unknown;nowMs?:number}){
 'use no memo'; if(!routing||typeof routing!=='object')return null;const raw=routing as Record<string,unknown>;if(!Object.hasOwn(raw,'activityCommitment'))return null;
 const p=commitment.safeParse(raw.activityCommitment);if(!p.success||Date.parse(p.data.expiresAt)<=nowMs)return <Text style={{...t.small,color:color.mute}}>{tr('layover.theActivitysMinimumCommitmentExitTime')}</Text>;
 return <Text style={{...t.small,color:color.ink}}>{p.data.interruptibility==='committed' ? tr('layover.cannotLeaveEarlyMinimumCommitmentAllow', { span: formatSpan(p.data.minimumCommitmentMinutes, 'minute', 'short'), span2: formatSpan(p.data.exitDelayMinutes, 'minute', 'short') }) : tr('layover.theSourceSaysActivityCanInterrupted', { span2: formatSpan(p.data.exitDelayMinutes, 'minute', 'short') })}</Text>;
}
