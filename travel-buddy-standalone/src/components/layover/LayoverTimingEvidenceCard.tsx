import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { z } from 'zod';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import { lay, press } from './layoverKit.tsx';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
const labels={deplane:'Leave the plane',arrival_immigration:'Passport control on arrival',baggage_claim:'Collect baggage',airport_exit:'Exit the airport',outbound_transport:'Travel there',return_transport:'Travel back',security_reentry:'Security on the way back in',baggage_recheck:'Check your bags in again',terminal_transfer:'Reach the terminal and gate',boarding_buffer:'Time kept for boarding',contingency:'Time kept in reserve'};
const minutes=z.number().finite().min(0).max(20000),instant=z.string().refine(v=>Number.isFinite(Date.parse(v)));
const estimate=z.object({valueMinutes:minutes,p50Minutes:minutes,p75Minutes:minutes,p90Minutes:minutes,confidence:z.enum(['LOW','MEDIUM','HIGH']),sourceClass:z.literal('HISTORICAL'),observedAt:instant,expiresAt:instant,sourceRefs:z.array(z.string().max(1000)).max(30)}).refine(v=>v.p50Minutes<=v.p75Minutes&&v.p75Minutes<=v.p90Minutes);
const ladder=z.object({stageLadder:z.object({percentile:z.enum(['p50','p75','p90']),stages:z.array(z.object({stage:z.enum(Object.keys(labels) as [keyof typeof labels,...Array<keyof typeof labels>]),estimate:z.unknown()})).length(11)})});
const OF_TEN={p50:'half of the people',p75:'three in four people',p90:'nine in ten people'}; export function LayoverTimingEvidenceCard({estimates,nowMs}:{estimates:unknown;nowMs?:number}){
 const [open,setOpen]=useState(false),[clock,setClock]=useState(Date.now());useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),30000);return()=>clearInterval(timer);},[]);
 const parsed=ladder.safeParse(estimates);if(!parsed.success||new Set(parsed.data.stageLadder.stages.map(s=>s.stage)).size!==11)return null;
 const now=nowMs??clock;
 return <View style={lay.panel} testID="layover-timing-evidence"><Pressable accessibilityRole="button" accessibilityState={{expanded:open}} {...webState({ expanded:open })} accessibilityLabel="How long each step takes" onPress={()=>setOpen(v=>!v)} style={press(lay.head,styles.fold)}><Text style={lay.title}>How long each step takes</Text>{open?<ChevronUp size={24} strokeWidth={2.3} color={brand.ink}/>:<ChevronDown size={24} strokeWidth={2.3} color={brand.ink}/>}</Pressable>{open&&<>
  <Text style={lay.quiet}>The time to be back keeps its cautious allowances. Measured times can only make them longer. The times of the single steps do not add up to a time for the whole way.</Text>
  {parsed.data.stageLadder.stages.map(s=>{const e=estimate.safeParse(s.estimate),fresh=e.success&&Date.parse(e.data.observedAt)<=now&&Date.parse(e.data.expiresAt)>now;return <View key={s.stage} style={lay.entry}><Text style={lay.lead}>{labels[s.stage]}</Text>{fresh&&e.success?<><Text style={lay.body}>Half of the people needed up to {e.data.p50Minutes} min, three in four up to {e.data.p75Minutes} min, nine in ten up to {e.data.p90Minutes} min</Text><Text style={lay.quiet}>Rumazi counts with what {OF_TEN[parsed.data.stageLadder.percentile]} needed, and never less than a minimum for safety. How sure this is: {e.data.confidence.toLowerCase()}. Measured {dayTime(e.data.observedAt)}, counts until {dayTime(e.data.expiresAt)}.</Text>{e.data.sourceRefs.filter(ref=>ref.startsWith('https://')).map(ref=><Text key={ref} style={lay.quiet}>{ref}</Text>)}</>:<Text style={lay.quiet}>Nothing current was measured for this step. The usual allowances still count. Travel times need a chosen route.</Text>}</View>;})}
 </>}</View>;
}
const commitment=z.object({interruptibility:z.enum(['interruptible','committed']),minimumCommitmentMinutes:minutes,exitDelayMinutes:minutes,expiresAt:instant});
export function LayoverActivityTimingNote({routing,nowMs=Date.now()}:{routing:unknown;nowMs?:number}){
 'use no memo'; if(!routing||typeof routing!=='object')return null;const raw=routing as Record<string,unknown>;if(!Object.hasOwn(raw,'activityCommitment'))return null;
 const p=commitment.safeParse(raw.activityCommitment);if(!p.success||Date.parse(p.data.expiresAt)<=nowMs)return <Text style={lay.quiet}>We could not confirm how long you must stay here and how long it takes to leave.</Text>;
 return <Text style={lay.body}>{p.data.interruptibility==='committed'?`You cannot leave early: stay at least ${p.data.minimumCommitmentMinutes} min.`:'You can leave this early, according to its source.'} Allow {p.data.exitDelayMinutes} min to leave. Both are counted in the checked visit time.</Text>;
}
const styles=StyleSheet.create({fold:{minHeight:44}});
