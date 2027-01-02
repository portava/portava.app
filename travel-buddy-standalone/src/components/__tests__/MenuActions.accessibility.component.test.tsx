import React from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { LocationPermissionPrompt } from '../LocationPermissionPrompt.tsx';
import { ProfilePreviewCard } from '../ProfilePreviewCard.tsx';
import { TelegraphFeedbackMenu } from '../TelegraphFeedbackMenu.tsx';
import { CompassFeedbackMenu } from '../compass/CompassFeedbackMenu.tsx';
import { WatchRadialMenu } from '../media/WatchRadialMenu.tsx';
import { sendFeedback } from '../../services/intelligence.ts';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';

jest.mock('../../context/LocationContext.tsx',()=>({
  ...jest.requireActual('../../context/LocationContext.tsx'),
  useLocationContext:()=>mockLocation,
}));
jest.mock('../../services/profile.ts',()=>({
  ...jest.requireActual('../../services/profile.ts'),
  getPublicProfile:(id:string)=>mockProfile(id),
}));
jest.mock('react-native-safe-area-context',()=>({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets:()=>({top:0,bottom:0,left:0,right:0}),
}));
jest.mock('../../lib/deferredNavigate.ts',()=>({
  ...jest.requireActual('../../lib/deferredNavigate.ts'),
  closeThenNavigate:jest.fn(),
}));
jest.mock('../../services/intelligence.ts',()=>({
  ...jest.requireActual('../../services/intelligence.ts'),
  sendFeedback:jest.fn(async()=>({ok:true})),
}));
jest.mock('../../hooks/compass/useCompassFeedback.ts',()=>({
  ...jest.requireActual('../../hooks/compass/useCompassFeedback.ts'),
  useCompassFeedback:()=>({sendFeedback:mockCompass}),
}));

const mockCompass=jest.fn();
const mockLocation={
  showPermissionPrompt:true,locationState:{permissionStatus:'unknown',userMessage:''},isLoading:false,
  requestLocation:jest.fn(),dismissPermissionPrompt:jest.fn(),openCityPicker:jest.fn(),
};
const profile=(username:string,hidden=false)=>({
  ok:true,data:{username,displayName:'Traveler '+username,bio:'About '+username,private:hidden},
});
let mockProfile:(name:string)=>Promise<unknown>;
beforeEach(()=>{
  mockProfile=async name=>profile(name);
  mockLocation.isLoading=false;
  mockLocation.locationState.permissionStatus='unknown';
});
afterEach(async()=>{await cleanup();jest.clearAllMocks();jest.restoreAllMocks();jest.useRealTimers();});

function checkReachable(control: ReturnType<typeof screen.getByRole>) {
  for (let parent=control.parent; parent; parent=parent.parent) {
    expect(parent.props.accessible).not.toBe(true);
  }
  return control;
}
function action(name:string) {
  return checkReachable(screen.getByRole('button',{name}));
}
test('every location choice is separate and a manual city or dismissal never grants access',async()=>{
  const view=await render(<LocationPermissionPrompt />);
  action('Choose City Manually');
  await fireEvent.press(action('Choose City Manually'));
  expect(mockLocation.openCityPicker).toHaveBeenCalledTimes(1);
  await fireEvent.press(action('Close location options'));
  await fireEvent.press(action('Not Now'));
  expect(mockLocation.dismissPermissionPrompt).toHaveBeenCalledTimes(2);
  expect(mockLocation.requestLocation).not.toHaveBeenCalled();
  await fireEvent.press(action('Enable Location'));
  expect(mockLocation.requestLocation).toHaveBeenCalledTimes(1);
  mockLocation.isLoading=true;
  await view.rerender(<LocationPermissionPrompt />);
  expect(screen.getByRole('button',{name:'Enable Location',disabled:true,busy:true})).toBeTruthy();
  mockLocation.isLoading=false;
  mockLocation.locationState.permissionStatus='denied';
  await view.rerender(<LocationPermissionPrompt />);
  expect(screen.queryByRole('button',{name:'Enable Location'})).toBeNull();
  expect(action('Choose City Manually')).toBeTruthy();
});

test('the preview offers separate close and view actions and hides the latter for a private profile',async()=>{
  const close=jest.fn();
  const card=(username:string)=><ProfilePreviewCard username={username} visible onClose={close} />;
  const view=await render(card('ana'));
  await screen.findByText('View full profile');
  await fireEvent.press(action('View full profile'));
  expect(closeThenNavigate).toHaveBeenCalledWith(close,'/u/ana');
  mockProfile=async id=>profile(id,true);
  await view.rerender(card('bea'));
  await screen.findByText('About bea');
  expect(screen.queryByText('View full profile')).toBeNull();
  await fireEvent.press(action('Close profile preview'));
  expect(close).toHaveBeenCalledTimes(1);
});

test('a late public profile cannot restore its action on a private preview',async()=>{
  let finish!:(v:unknown)=>void;
  mockProfile=name=>name==='ana'?new Promise(resolve=>{finish=resolve;}):Promise.resolve(profile(name,true));
  const card=(username:string)=><ProfilePreviewCard username={username} visible onClose={jest.fn()} />;
  const view=await render(card('ana'));
  await view.rerender(card('bea'));
  await screen.findByText('About bea');
  await act(async()=>{finish(profile('ana'));});
  expect(screen.queryByText('About ana')).toBeNull();
  expect(screen.queryByText('View full profile')).toBeNull();
  expect(screen.getByText('About bea')).toBeTruthy();
});

test('Telegraph cancellation sends no signal and each choice is reachable separately',async()=>{
  const save=jest.fn();
  await render(<TelegraphFeedbackMenu recommendationId="r1" category="places" onSave={save} />);
  await fireEvent.press(screen.getByLabelText('Feedback options'));
  await screen.findByText('More like this');
  for(const label of ['More like this','Less like this','Not for me','Save','Dismiss']) action(label);
  await fireEvent.press(action('Cancel'));
  expect(sendFeedback).not.toHaveBeenCalled();
  await fireEvent.press(action('Feedback options'));
  await fireEvent.press(action('Save'));
  expect(sendFeedback).toHaveBeenCalledWith('r1','places','save',undefined);
  await waitFor(()=>expect(save).toHaveBeenCalledTimes(1)); // its own sheet opens once this one is gone
});

test('an advice that nobody keeps offers no Save, and an answer the server did not take can be given again',async()=>{
  const dismiss=jest.fn(),alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  jest.mocked(sendFeedback).mockResolvedValueOnce({ok:false}).mockResolvedValueOnce({ok:false});
  await render(<TelegraphFeedbackMenu recommendationId="r1" category="places" onDismiss={dismiss} />);
  await fireEvent.press(screen.getByLabelText('Feedback options'));
  await screen.findByText('Not for me');
  expect(screen.queryByText('Save')).toBeNull();
  await fireEvent.press(action('Less like this'));
  await waitFor(()=>expect(alert).toHaveBeenCalledWith('Could not save your answer',expect.any(String)));
  expect(dismiss).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('Feedback options'));
  await fireEvent.press(action('Not for me'));
  await waitFor(()=>expect(dismiss).toHaveBeenCalledTimes(1)); // the list says itself what became of it
  expect(alert).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Feedback options')).toBeTruthy();
  alert.mockRestore();
});

/** The iOS dismissal report of the open menu; read it before the menu closes. */
const menuGone=(root:any):(()=>void)|undefined=>{
  const find=(node:any):any=>!node||typeof node==='string'?null:node.props?.onRequestClose?node:(node.children??[]).map(find).find(Boolean);
  return find(root)?.props.onDismiss;
};
test('Compass explanation and cancel stay separate from feedback writes',async()=>{
  const explain=jest.fn();
  await render(<CompassFeedbackMenu itemType="place" recommendationId="r1" onWhyPress={explain} />);
  await fireEvent.press(screen.getByLabelText('More options'));
  await screen.findByText('Not now');
  action('Not now');
  await fireEvent.press(action('Cancel'));
  await fireEvent.press(action('More options'));
  const gone=menuGone(screen.container);
  await fireEvent.press(action('Why am I seeing this?'));
  expect(explain).not.toHaveBeenCalled();
  await act(async()=>gone?.());
  expect(explain).toHaveBeenCalledTimes(1);
  expect(mockCompass).not.toHaveBeenCalled();
});

test('Watch actions remain separate from the dismiss control',async()=>{
  const trip=jest.fn(),save=jest.fn(),close=jest.fn();
  await render(<WatchRadialMenu visible onDismiss={close} onAddToTrip={trip} onSaveGem={save}
    onShareTelegraph={jest.fn()} onFindHere={jest.fn()} />);
  for(const label of ['Save Gem','Add to Trip','Telegraph','Find here','Close menu']) action(label);
  await fireEvent.press(action('Add to Trip'));
  expect(trip).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

test.each(['refused','offline'])('a %s preview clears older details and provides a working retry',async reason=>{
  const card=(name:string)=><ProfilePreviewCard username={name} visible onClose={jest.fn()} />;
  const view=await render(card('ana'));
  await screen.findByText('About ana');
  mockProfile=async()=>{
    if(reason==='offline') throw new Error('offline');
    return {ok:false,errorKind:'network_unreachable'};
  };
  await view.rerender(card('bea'));
  expect(screen.queryByText('About ana')).toBeNull();
  expect(screen.queryByText('View full profile')).toBeNull();
  mockProfile=async name=>profile(name,true);
  await fireEvent.press(action('Retry profile'));
  await screen.findByText('About bea');
  expect(screen.queryByText('View full profile')).toBeNull();
});

test('a profile removed while loading cannot leave the previous preview underneath the refusal',async()=>{
  const card=(name:string)=><ProfilePreviewCard username={name} visible onClose={jest.fn()} />;
  const view=await render(card('ana'));
  await screen.findByText('About ana');
  mockProfile=async()=>({ok:false,errorKind:'not_found'});
  await view.rerender(card('bea'));
  await screen.findByText('User not found');
  expect(screen.queryByText('About ana')).toBeNull();
  expect(screen.queryByText('View full profile')).toBeNull();
});

test.each([true,false])('Watch keeps explicit dismissal while a screen reader is active (%s)', async enabled=>{
  jest.useFakeTimers();
  jest.spyOn(AccessibilityInfo,'isScreenReaderEnabled').mockResolvedValue(enabled);
  const close=jest.fn();
  await render(<WatchRadialMenu visible onDismiss={close} onAddToTrip={jest.fn()} onSaveGem={jest.fn()}
    onShareTelegraph={jest.fn()} onFindHere={jest.fn()} />);
  await act(async()=>{jest.advanceTimersByTime(5000);});
  expect(close).toHaveBeenCalledTimes(enabled ? 0 : 1);
  if(enabled){
    await fireEvent.press(action('Close menu'));
    await act(async()=>{jest.advanceTimersByTime(500);});
    expect(close).toHaveBeenCalledTimes(1);
  }
});
test('a screen reader change outranks a delayed initial setting',async()=>{
  jest.useFakeTimers();
  let answer!:(active:boolean)=>void;
  jest.spyOn(AccessibilityInfo,'isScreenReaderEnabled').mockImplementation(()=>new Promise(resolve=>{answer=resolve;}));
  const listeners=jest.spyOn(AccessibilityInfo,'addEventListener');
  const close=jest.fn();
  await render(<WatchRadialMenu visible onDismiss={close} onAddToTrip={jest.fn()} onSaveGem={jest.fn()}
    onShareTelegraph={jest.fn()} onFindHere={jest.fn()} />);
  // React Native overloads addEventListener. Jest infers only its final event.
  const events:ReadonlyArray<readonly [string,unknown]>=listeners.mock.calls;
  const change=events.find(([event])=>event==='screenReaderChanged')?.[1];
  if(typeof change!=='function') throw new Error('Screen-reader listener was not registered');
  expect(change).toBeDefined();
  await act(async()=>{change?.(true);answer(false);});
  await act(async()=>{jest.advanceTimersByTime(5000);});
  expect(close).not.toHaveBeenCalled();
  await act(async()=>{change?.(false);jest.advanceTimersByTime(5000);});
  expect(close).toHaveBeenCalledTimes(1);
});
