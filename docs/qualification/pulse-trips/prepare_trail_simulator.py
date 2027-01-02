"""Prepare a disposable Expo client for the mounted Trail sponsor fixture."""
import json
from pathlib import Path
import shutil
import sys

mobile = Path(__file__).resolve().parents[3] / 'travel-buddy-standalone'
out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=False)
deps = (mobile / 'node_modules').resolve(strict=True)
(out / 'node_modules').symlink_to(deps, target_is_directory=True)
package = json.loads((mobile / 'package.json').read_text())
package.update(name='trail-review-local', main='index.js')
(out / 'package.json').write_text(json.dumps(package))
(out / 'app.json').write_text(json.dumps({'expo': {'name':'Trail review fixture','slug':'trail-review-fixture',
    'scheme':'travelbuddy','ios':{'bundleIdentifier':'com.passporttravelbuddy.app'}}}))
(out / 'metro.config.js').write_text("const c=require('expo/metro-config').getDefaultConfig(__dirname);c.useWatchman=false;c.watchFolders=["+json.dumps(str(deps))+"];module.exports=c;")
(out / 'babel.config.js').write_text("module.exports={presets:['babel-preset-expo'],plugins:['react-native-reanimated/plugin']};")
for path in ['src/hooks/usePrivateSurfaceKey.ts','src/services/discoveryViewerScope.ts','src/theme/tokens.ts','src/hooks/useScreenFocused.ts','src/features/trips/shared/tripLocalTime.ts',
             'src/platform/input-assistance/paste/itineraryTimes.ts','src/features/trips/shared/ZonedTimeField.tsx','src/features/eventMenu/controls.tsx','src/features/eventMenu/api.ts',
             'src/features/discovery/shared/discoveryStyles.ts','src/features/trips/planning/WholeTrailReviews.tsx',
             'src/features/trips/planning/TrailFarePayments.tsx','src/features/trips/planning/CompassTrailPreview.tsx','src/features/trips/planning/TrailPartyProposal.tsx']:
    dest = out / path
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(mobile / path,dest)
(out / 'fixture.json').write_text(json.dumps({'base':'http://127.0.0.1:1','actor':'','trip':''}))
services = out / 'src/services'
services.mkdir(exist_ok=True)
(out / 'src/lib').mkdir(exist_ok=True)
(out / 'src/lib/supabase.ts').write_text("export const isSupabaseConfigured=false; export const supabase=null;")
(services / 'messagingOwnerRequest.ts').write_text("""
import fixture from '../../fixture.json';
export function captureMessagingOwnerRequest() {
  let active=true;
  return {ownerId:fixture.actor,sessionId:'local-simulator',isCurrent:()=>active,invalidate:()=>{active=false;}};
}
""")
(services / 'ownedApiRequest.ts').write_text("""
import fixture from '../../fixture.json';
export async function fetchOwnedApi(path,options={}) {
  const prefix='/api/trips/'+fixture.trip+'/plan/whole-trails';
  const compass='/api/compass/trips/'+fixture.trip+'/trail-reviews/'+fixture.request+'?';
  const write=options.method==='POST';
  if (!/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(fixture.base) || !options.owner?.isCurrent() ||
    (write ? path!==prefix+'/'+fixture.request+'/responses' || !['withdraw_payment','approve_payment'].includes(options.body?.action) :
      ![prefix,prefix+'/'+fixture.request].includes(path) && !path.startsWith(compass))) throw Error('Outside local fixture');
  const r=await fetch(fixture.base+path.slice(4),{method:options.method||'GET',headers:{Authorization:'Bearer admin','Content-Type':'application/json'},
    ...(write?{body:JSON.stringify(options.body)}:{})});
  if (!options.owner.isCurrent()) throw Error('Session changed');
  return r;
}
""")
(out / 'app').mkdir()
(out / 'index.js').write_text("""
import React from 'react';
import {registerRootComponent} from 'expo';
import {ExpoRoot} from 'expo-router';
const routes=require.context('./app');
registerRootComponent(()=> <ExpoRoot context={routes}/>);
""")
(out / 'app/index.js').write_text("""
import React from 'react';
import {SafeAreaView,ScrollView} from 'react-native';
import {WholeTrailReviews} from '../src/features/trips/planning/WholeTrailReviews';
import fixture from '../fixture.json';
export default function Review(){React.useEffect(()=>{void require('expo-splash-screen').hideAsync();},[]);return <SafeAreaView style={{flex:1,backgroundColor:'white'}}><ScrollView><WholeTrailReviews tripId={fixture.trip}/></ScrollView></SafeAreaView>;}
""")
