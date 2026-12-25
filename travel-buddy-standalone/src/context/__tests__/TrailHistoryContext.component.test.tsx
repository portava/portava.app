import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { TrailHistoryProvider, useTrailHistory } from '../TrailHistoryContext.tsx';
import { requestTrailHistoryPreference } from '../../services/discoveryTrailPrivacy.ts';
import { TrailOpenHistorySettings } from '../../components/privacy/TrailOpenHistorySettings.tsx';

let mockOwner: string | null = 'A';
let mockReleased = false;
// NOTE: authenticated session and public feature switches are controlled independently.
jest.mock('../SessionContext.tsx', () => ({ useSession: () => ({ userId: mockOwner }) }));
jest.mock('../FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => mockReleased }) }));
// NOTE: the transport checks owner/token binding separately; here requests are held to race account changes.
jest.mock('../../services/discoveryTrailPrivacy.ts', () => ({ requestTrailHistoryPreference: jest.fn() }));
const request = requestTrailHistoryPreference as jest.Mock;
const initial = { enabled: false, available: true, version: null, hasHistory: false };
const version = '33333333-3333-4333-8333-333333333333';
let current: ReturnType<typeof useTrailHistory>;
function Probe() { current = useTrailHistory(); return null; }
const tree = (settings = false) => <TrailHistoryProvider><Probe />{settings ? <TrailOpenHistorySettings /> : null}</TrailHistoryProvider>;
beforeEach(() => { mockOwner = 'A'; mockReleased = false; request.mockReset(); });

it('the closed release does zero browsing work, while Privacy Settings still lets a traveler clear or pause',async()=>{
  request.mockResolvedValue({ ...initial, available:false });
  const view = await render(tree()); expect(request).not.toHaveBeenCalled();
  await view.rerender(tree(true)); await waitFor(()=>expect(current.preference?.available).toBe(false));
  expect(view.getByText(/If you turn this on, Portava remembers/)).toBeTruthy();
  expect(view.getByTestId('trail-history-switch').props.disabled).toBe(true);
  await act(async()=>{await current.update('clear');});
  expect(request.mock.calls.at(-1)?.slice(0,2)).toEqual(['A','clear']);
});
it('an old account read cannot select consent for the next account and pending clear stops collection immediately',async()=>{
  mockReleased=true;
  const pending = new Map<string,(value:unknown)=>void>();
  request.mockImplementation((owner,op)=>new Promise(resolve=>pending.set(owner+op,resolve)));
  const view=await render(tree()); await waitFor(()=>expect(pending.has('Aget')).toBe(true));
  mockOwner='B'; await view.rerender(tree()); await waitFor(()=>expect(pending.has('Bget')).toBe(true));
  await act(async()=>{pending.get('Aget')!({...initial,enabled:true,version});});
  expect(current.preference).toBeNull();
  await act(async()=>{pending.get('Bget')!({...initial,enabled:true,version,hasHistory:true});});
  expect(current.owner).toBe('B'); expect(current.preference?.enabled).toBe(true);
  await act(async()=>{void current.update('clear');});
  expect(current.preference).toBeNull();
  await act(async()=>{pending.get('Bclear')!({...initial,enabled:true,version:'44444444-4444-4444-8444-444444444444'});});
  expect(current.preference?.hasHistory).toBe(false);
  mockOwner=null;await view.rerender(tree());expect(current.preference).toBeNull();
});
