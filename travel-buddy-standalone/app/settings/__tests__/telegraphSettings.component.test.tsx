import React from 'react';
import { render, act, fireEvent } from '@testing-library/react-native';
import Settings from '../index';
import { TelegraphSuggestionTray } from '../../../src/components/TelegraphSuggestionTray.tsx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
// NOTE: intentionally exhaustive — device-only legacy storage.
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), removeItem: jest.fn(async () => {}),
}));
import Connected from '../../profile/edit/connected';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockViewer = 'guest';
let mockSession = 'first';
let mockTokenGate: Promise<void> | null = null;
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({top:0,right:0,left:0,bottom:0}),
}));
// NOTE: intentionally exhaustive — focused throughout the test, without native navigation.
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]), router: {} }));
// NOTE: intentionally exhaustive — local viewer and the SDK stub below share the same identity.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockViewer, configured: true, isAuthed: true }),
}));
// NOTE: intentionally exhaustive — real observer, fake SDK transport.
jest.mock('../../../src/lib/supabase', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: {
    auth: {
      listeners,
      getSession: async () => ({ data: { session: { user: { id: mockViewer } } } }),
      onAuthStateChange: (listener: unknown) => {
        listeners.add(listener);
        return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
      },
    },
    from: () => ({ select: () => ({ eq: (_field: string, id: string) => ({
      maybeSingle: async () => ({ data: { role: id === 'staff' ? 'admin' : 'user', account_status: 'active' } }),
    }) }) }),
  } };
});
// NOTE: intentionally exhaustive — issue a synthetic token to the current viewer.
jest.mock('../../../src/services/apiToken.ts', () => ({
  freshToken: async () => {
    if (mockTokenGate) await mockTokenGate;
    return require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken(mockViewer, mockSession);
  },
}));
// NOTE: intentionally exhaustive — isolate unrelated deletion lookup.
jest.mock('../../../src/services/profile', () => ({ getAccountDeletionRequest: async () => ({ ok: false }) }));
// NOTE: intentionally exhaustive — isolate unrelated preference reads.
jest.mock('../../../src/services/intelligence', () => ({ fetchPreferences: async () => ({ ok: false }) }));
// NOTE: intentionally exhaustive — no flag provider needed for rendering unrelated rows.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
// NOTE: intentionally exhaustive — no live feature configuration.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false }) }));
// NOTE: intentionally exhaustive — isolate unrelated native input.
jest.mock('../../../src/platform/input-assistance/components/InputAssistanceSettings', () => ({ InputAssistanceSettings: () => null }));
// NOTE: intentionally exhaustive — isolate native navigation header.
jest.mock('../../../src/components/ScreenHeader', () => ({ ScreenHeader: () => null }));

const originalFetch = global.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
function switchTo(id: string, session = 'first') {
  mockSession = session;
  mockViewer = id;
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, session);
}
// NOTE: intentionally exhaustive — separate preferences outside this test.
jest.mock('../../../src/context/LanguagePreferenceContext', () => ({useLanguagePreference: () => ({preferredLanguage:null})}));
jest.mock('../../../src/services/tagging', () => ({
  ...jest.requireActual('../../../src/services/tagging'),
  getTagPermission: async () => ({ok:true,data:{tagPermission:'anyone'}}),
  fetchPendingTags: async () => ({status:'disabled'}),
}));
const prefs = {show_telegraph_dm:false, show_telegraph_trip:true, show_telegraph_circle:false};
function receipt(userId: string, settings: unknown = prefs) {
  return {ok:true,status:200,json:async()=>({ok:true,userId,settings})} as Response;
}
function pause<T>() {
  let resume!: (value: T) => void;
  const promise = new Promise<T>(resolve=>{resume=resolve;});
  return {promise,resume};
}
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockTokenGate = null;
  switchTo('guest');
  global.fetch = jest.fn(async () => receipt(mockViewer));
});
afterEach(() => {
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
  global.fetch = originalFetch;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
for (const [label, Screen, name] of [
  ['Settings', Settings, 'Suggestions in direct messages'],
  ['Connected features', Connected, 'Direct messages'],
] as const) {
  describe(label, () => {
    const mount = () => render(<Screen />);
    it('withholds unknown settings and retries the read without sending a change', async () => {
      const fetch = jest.mocked(global.fetch);
      fetch.mockResolvedValueOnce(receipt('guest', {show_telegraph_dm:true}));
      const view = await mount();
      expect(view.queryByLabelText(name)).toBeNull();
      await fireEvent.press(view.getByText('Check settings again'));
      expect(view.getByLabelText(name).props.value).toBe(false);
      expect(fetch.mock.calls.map(([,opts])=>opts?.method ?? 'GET')).toEqual(['GET','GET']);
    });
    it('keeps the confirmed value during save, suppresses a repeat tap and reconciles a lost reply', async () => {
      const view = await mount();
      const result = pause<Response>();
      const fetch = jest.mocked(global.fetch);
      fetch.mockReturnValueOnce(result.promise);
      const change = (value: boolean) => view.getByLabelText(name).props.onChange({nativeEvent:{value}});
      await act(async()=>{ void change(true); void change(true); });
      expect(view.getByLabelText(name).props.value).toBe(false);
      expect(view.getByText('Saving chat settings…')).toBeTruthy();
      expect(fetch.mock.calls.filter(([,o])=>o?.method==='PATCH')).toHaveLength(1);
      fetch.mockResolvedValueOnce(receipt('guest',{...prefs,show_telegraph_dm:true}));
      await act(async()=>result.resume({ok:false,status:503} as Response));
      expect(view.queryByLabelText(name)).toBeNull();
      await fireEvent.press(view.getByText('Check settings again'));
      expect(view.getByLabelText(name).props.value).toBe(true);
      expect(fetch.mock.calls.filter(([,o])=>o?.method==='PATCH')).toHaveLength(1);
    });
    it('requires the saved value and owner even on HTTP 200', async () => {
      const view = await mount();
      for (const bad of [receipt('other',{...prefs,show_telegraph_dm:true}), receipt('guest')]) {
        jest.mocked(global.fetch).mockResolvedValueOnce(bad);
        await fireEvent(view.getByLabelText(name),'change',{nativeEvent:{value:true}});
        expect(view.queryByLabelText(name)).toBeNull();
        await fireEvent.press(view.getByText('Check settings again'));
      }
      jest.mocked(global.fetch).mockResolvedValueOnce(receipt('guest',{...prefs,show_telegraph_dm:true}));
      await fireEvent(view.getByLabelText(name),'change',{nativeEvent:{value:true}});
      expect(view.getByLabelText(name).props.value).toBe(true);
    });
    it('retires the prior viewer’s late save after switching accounts', async () => {
      const view = await mount();
      const late = pause<Response>();
      jest.mocked(global.fetch).mockReturnValueOnce(late.promise);
      await fireEvent(view.getByLabelText(name),'change',{nativeEvent:{value:true}});
      expect(view.getByText('Saving chat settings…')).toBeTruthy();
      await act(async()=>switchTo('next'));
      await view.rerender(<Screen />);
      await act(async()=>late.resume(receipt('guest',{...prefs,show_telegraph_dm:true})));
      expect(view.getByLabelText(name).props.value).toBe(false);
    });
    it('retires the prior viewer’s late initial read', async () => {
      const late = pause<Response>();
      jest.mocked(global.fetch).mockReturnValueOnce(late.promise);
      const view = await mount();
      expect(view.queryByLabelText(name)).toBeNull();
      await act(async()=>switchTo('next'));
      await view.rerender(<Screen />);
      await act(async()=>late.resume(receipt('guest',{...prefs,show_telegraph_dm:true})));
      expect(view.getByLabelText(name).props.value).toBe(false);
    });
    it('does not issue a write with a replacement login during token refresh', async () => {
      const view = await mount();
      const late = pause<void>();
      mockTokenGate = late.promise;
      await act(async()=>{view.getByLabelText(name).props.onChange({nativeEvent:{value:true}});});
      await act(async()=>{switchTo('guest','second'); mockTokenGate=null; late.resume();});
      await view.rerender(<Screen />);
      expect(jest.mocked(global.fetch).mock.calls.filter(([,o])=>o?.method==='PATCH')).toHaveLength(0);
    });
  });
}

describe('Suggestions in the conversation', () => {
  const threadId = '22222222-0000-4000-8000-000000000002';
  const messageId = '33333333-0000-4000-8000-000000000003';
  const id = '44444444-0000-4000-8000-000000000004';
  const tripId = '55555555-0000-4000-8000-000000000005';
  const card = {id, title:'Private dinner', intent_type:'food', category:'food', action_type:'start_time_poll',
    reason:'Dinner', created_at:new Date().toISOString(), expires_at:'2099-01-01T00:00:00Z'};
  function reply(over: object = {}) {
    return {ok:true,status:200,json:async()=>({ userId:'guest',threadId,suggestions:[card], ...over })} as Response;
  }
  const tray = <TelegraphSuggestionTray threadId={threadId} />;
  beforeEach(()=>{jest.clearAllMocks(); jest.mocked(global.fetch).mockResolvedValue(reply());});
  it('does not paint a legacy card while offline or after an opt-out', async () => {
    const late = pause<Response>();
    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(JSON.stringify({savedAt:Date.now(),suggestions:[card]}));
    jest.mocked(global.fetch).mockReturnValueOnce(late.promise);
    const view = await render(tray);
    expect(view.queryByText(card.title)).toBeNull();
    await act(async()=>late.resume(reply({suggestions:[]})));
    expect(view.queryByText(card.title)).toBeNull();
  });
  it('rejects foreign lists and drops stale cards on session replacement', async () => {
    const view = await render(tray);
    expect(view.getByText(card.title)).toBeTruthy();
    expect(JSON.stringify(jest.mocked(AsyncStorage.setItem).mock.calls)).not.toContain(card.title);
    await act(async()=>switchTo('someone'));
    expect(view.queryByText(card.title)).toBeNull();
    jest.mocked(global.fetch).mockResolvedValue(reply({userId:'new',threadId:'another'}));
    await act(async()=>switchTo('new'));
    expect(view.queryByText(card.title)).toBeNull();
  });
  it('only sends the new message ID once and discards a slower prior load', async () => {
    const late = pause<Response>();
    const fetch = jest.mocked(global.fetch);
    fetch.mockReturnValueOnce(late.promise);
    const view = await render(tray);
    fetch.mockResolvedValue(reply({suggestions:[{...card,title:'New'}]}));
    await view.rerender(<TelegraphSuggestionTray threadId={threadId} messageId={messageId} />);
    expect(view.getByText('New')).toBeTruthy();
    await act(async()=>late.resume(reply()));
    expect(view.queryByText(card.title)).toBeNull();
    const writes = fetch.mock.calls.filter(([,o])=>o?.method==='POST');
    expect(writes).toHaveLength(1);
    expect(String(writes[0][0])).toBe('https://api.test/api/threads/'+threadId+'/telegraph/suggestions');
    expect(JSON.parse(String(writes[0][1]?.body))).toEqual({messageId});
  });
  it('rechecks visibility after background and discards a late write', async () => {
    const listen = AppState.addEventListener;
    const listener = jest.fn<ReturnType<typeof listen>, Parameters<typeof listen>>(()=>({remove:jest.fn()}));
    AppState.addEventListener = listener;
    try {
      const view = await render(tray);
      const late = pause<Response>();
      jest.mocked(global.fetch).mockReturnValueOnce(late.promise).mockResolvedValue(reply({suggestions:[]}));
      await fireEvent.press(view.getByText('Start Poll'));
      const change = (state:string) => listener.mock.calls.forEach(([event, callback]) => {
        if (event === 'change') (callback as (s:string)=>void)(state);
      });
      await act(async()=>change('background'));
      expect(view.queryByText(card.title)).toBeNull();
      await act(async()=>change('active'));
      await act(async()=>late.resume(reply({ok:true,suggestionId:id,messageId})));
      expect(view.queryByText(card.title)).toBeNull();
      expect(jest.mocked(global.fetch).mock.calls.filter(([,o])=>o?.method==='POST')).toHaveLength(1);
    } finally {AppState.addEventListener = listen;}
  });
  it('withholds expired cards and removes a visible one at expiry', async () => {
    jest.useFakeTimers({doNotFake:['queueMicrotask','nextTick','setImmediate']});
    try {
      jest.mocked(global.fetch).mockResolvedValue(reply({suggestions:[
        {...card,id:messageId,title:'Past', expires_at:new Date(Date.now()-1).toISOString()},
        {...card,expires_at:new Date(Date.now()+5000).toISOString()},
      ]}));
      const view = await render(tray);
      expect(view.queryByText('Past')).toBeNull();
      expect(view.getByText(card.title)).toBeTruthy();
      await act(async()=>jest.advanceTimersByTime(5000));
      expect(view.queryByText(card.title)).toBeNull();
    } finally {jest.useRealTimers();}
  });
  it('does not claim success or invite replay of a poll with a mismatched receipt', async () => {
    const view = await render(tray);
    jest.mocked(global.fetch).mockResolvedValueOnce(reply({ok:true,suggestionId:'another',messageId}));
    await fireEvent.press(view.getByText('Start Poll'));
    expect(view.getByText(/Check the conversation/)).toBeTruthy();
    expect(view.queryByText('Start Poll')).toBeNull();
  });
  it('honors a valid poll receipt even if secondary card retirement failed', async () => {
    const view = await render(tray);
    jest.mocked(global.fetch).mockResolvedValueOnce(reply({ok:true,suggestionId:id,messageId,suggestionRetired:false}));
    await fireEvent.press(view.getByText('Start Poll'));
    expect(view.queryByText(card.title)).toBeNull();
    expect(view.queryByText(/Check the conversation/)).toBeNull();
  });
  it('adds to the authorized trip from a trip chat and requires its exact receipt', async () => {
    const pick = jest.fn();
    const fetch = jest.mocked(global.fetch);
    fetch.mockResolvedValueOnce(reply({suggestions:[{...card,action_type:'add_to_plan',trip_id:tripId}]}))
      .mockResolvedValueOnce(reply({ok:true,suggestionId:id,tripId:threadId,planItem:{id:messageId}}));
    const view = await render(<TelegraphSuggestionTray threadId={threadId} onAddToPlan={pick} />);
    await fireEvent.press(view.getByText('Add to Plan'));
    expect(pick).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({title:card.title,tripId});
    expect(view.getByText(/Check the trip plan/)).toBeTruthy();
  });
  it('binds the selected plan in a direct conversation', async () => {
    const fetch = jest.mocked(global.fetch);
    fetch.mockResolvedValueOnce(reply({suggestions:[{...card,action_type:'add_to_plan'}]}))
      .mockResolvedValueOnce(reply({ok:true,suggestionId:id,tripId,planItem:{id:messageId}}));
    const view = await render(<TelegraphSuggestionTray threadId={threadId} onAddToPlan={async()=>tripId} />);
    await fireEvent.press(view.getByText('Add to Plan'));
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({title:card.title,tripId});
    expect(view.queryByText(/Check the trip plan/)).toBeNull();
    expect(view.queryByText(card.title)).toBeNull();
  });
  it('withholds the meetup form when a response cites another conversation', async () => {
    const show = jest.fn();
    const fetch = jest.mocked(global.fetch);
    fetch.mockResolvedValueOnce(reply({suggestions:[{...card,action_type:'create_meetup'}]}))
      .mockResolvedValueOnce(reply({ok:true,suggestionId:id,prefill:{title:'dinner',location:'park',threadId:tripId,tripId:null}}));
    const view = await render(<TelegraphSuggestionTray threadId={threadId} onCreateMeetup={show} />);
    await fireEvent.press(view.getByText('Create Meetup'));
    expect(show).not.toHaveBeenCalled();
    expect(view.getByText(/Reopen the conversation/)).toBeTruthy();
  });
  describe('remote changes during continuous focus', () => {
    beforeEach(() => { jest.useFakeTimers({doNotFake:['queueMicrotask','nextTick','setImmediate']}); });
    afterEach(() => { jest.useRealTimers(); });
    const minute = () => act(async () => { await jest.advanceTimersByTimeAsync(60_000); });

    it('rechecks by GET without regenerating and stops after remote opt-out', async () => {
      const fetch = jest.mocked(global.fetch);
      const view = await render(<TelegraphSuggestionTray threadId={threadId} messageId={messageId} />);
      expect(view.getByText(card.title)).toBeTruthy();
      await minute();
      expect(view.getByText(card.title)).toBeTruthy();
      fetch.mockResolvedValueOnce(reply({suggestions:[]}));
      await minute();
      expect(view.queryByText(card.title)).toBeNull();
      await minute();
      expect(fetch.mock.calls.map(([,options]) => options?.method ?? 'GET')).toEqual(['POST','GET','GET']);
    });

    it('withdraws a pending trip picker when approval is lost, even after late selection', async () => {
      const late = pause<string>();
      const fetch = jest.mocked(global.fetch);
      fetch.mockResolvedValueOnce(reply({suggestions:[{...card,action_type:'add_to_plan'}]}));
      const abort = jest.fn();
      const view = await render(<TelegraphSuggestionTray threadId={threadId} onAddToPlan={(_, intent) => {
        intent.signal.addEventListener('abort', abort);
        return late.promise;
      }} />);
      await fireEvent.press(view.getByText('Add to Plan'));
      fetch.mockResolvedValueOnce({ok:false,status:403} as Response);
      await minute();
      expect(abort).toHaveBeenCalledTimes(1);
      expect(view.queryByText(card.title)).toBeNull();
      await act(async () => late.resume(tripId));
      expect(fetch.mock.calls.filter(([,options]) => options?.method === 'POST')).toHaveLength(0);
    });

    it('discards a replaced trip destination even if the suggestion ID stays the same', async () => {
      const view = await render(tray);
      jest.mocked(global.fetch).mockResolvedValueOnce(reply({suggestions:[{...card,trip_id:tripId}]}));
      await minute();
      expect(view.queryByText(card.title)).toBeNull();
    });
  });

  it('never writes into a new session after selecting a trip', async () => {
    const late = pause<string>();
    jest.mocked(global.fetch).mockResolvedValueOnce(reply({suggestions:[{...card,action_type:'add_to_plan'}]}));
    const view = await render(<TelegraphSuggestionTray threadId={threadId} onAddToPlan={()=>late.promise} />);
    await fireEvent.press(view.getByText('Add to Plan'));
    await act(async()=>switchTo('new'));
    await act(async()=>late.resume(tripId));
    expect(jest.mocked(global.fetch).mock.calls.filter(([,o])=>o?.method==='POST')).toHaveLength(0);
  });
});
