import React from 'react';
import { Alert } from 'react-native';
import { render, act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import PassportLayoutScreen from '../passport-layout';
import { PassportSectionReorderSheet } from '../../../../src/components/passport/PassportSectionReorderSheet';

import { markProfileStale } from '../../../../src/hooks/usePassport';
import { setDiscoveryViewerFromSession } from '../../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../../src/services/__tests__/observedOwnerSessionFixture.ts';
jest.mock('../../../../src/lib/supabase.ts', () => require('../../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../../src/services/apiToken.ts'), freshToken:async () => mockToken,
}));
let mockUser = 'one';
let mockToken='';
// NOTE: the focus suite exercises the Passport subscriber independently.
jest.mock('../../../../src/hooks/usePassport', () => ({ markProfileStale: jest.fn() }));
function signIn(id:string) {
  mockToken=observedOwnerAccessToken(id,'s-'+id);
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id,'s-'+id);
}
// NOTE: switch foreground travelers independently of the transport.
jest.mock('../../../../src/context/SessionContext', () => ({useSession: () => ({userId:mockUser})}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { canGoBack: () => false, back: jest.fn() },
  useNavigation: () => ({ addListener: jest.fn(() => jest.fn()) }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({top:0, bottom:0, left:0, right:0}),
}));
// NOTE: render actual buttons without native keyboard and navigation insets.
jest.mock('../../../../src/hooks/useBottomInset.ts', () => ({ PlainBottomFiller: () => null }));
// NOTE: no native keyboard resizing in this renderer.
jest.mock('../../../../src/components/ui/KeyboardSafeView.tsx', () => {
  const { View } = require('react-native');
  return { KeyboardSafeView: View, KeyboardSafeScrollView: View };
});

const originalFetch = globalThis.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const saved = jest.fn();
const close = jest.fn();
// origin/main moved Stamps after Posts & Tabs in CANONICAL_SECTION_ORDER (passportSections.ts).
const canonical = ['identity','highlights','tabs','stamps','dossier'];
const moved = ['identity','highlights','tabs','dossier','stamps'];
const button = (name:string) => screen.getByRole('button',{name});
const press = (name:string) => fireEvent.press(button(name));
const sheet = () => <PassportSectionReorderSheet visible initialOrder={[...canonical]}
  initialHidden={['identity','dossier']} onSaved={saved} onClose={close} />;
const writes: unknown[] = [];
const reply = (data: unknown) => ({ ok:true, status:200, json:async () => data }) as Response;
let respond: (body:object) => Response | Promise<Response>;
let readId: string;
beforeEach(() => {
  jest.mocked(markProfileStale).mockClear();
  saved.mockClear(); close.mockClear(); writes.length=0;
  readId=mockUser='one';
  signIn(mockUser);
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  jest.spyOn(Alert,'alert').mockImplementation(() => {});
  respond=body => reply({id:mockUser,...body});
  globalThis.fetch=jest.fn(async (_url,opts) => {
    if (opts?.method !== 'PATCH') return reply({id:readId,passportSectionOrder:null,passportHiddenSections:['dossier']});
    const body=JSON.parse(String(opts.body));
    writes.push(body);
    return respond(body);
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  globalThis.fetch=originalFetch;
  if (originalBase===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=originalBase;
});

describe.each(['sheet','settings'])('Passport section editor in %s', surface => {
  const save = surface==='sheet'?'Save section order':'Save layout';
  const editor = () => surface==='sheet'?sheet():<PassportLayoutScreen />;
  const open = async () => {
    const ui=await render(editor());
    expect(button('Hide Stamps')).toBeTruthy();
    return ui;
  };
  it('can move each section independently, with boundaries and the exact visibility patch', async () => {
    await open();
    for (const label of ['Identity Card','Stamps','Highlights','Posts & Tabs','Dossier']) {
      for (const direction of ['up','down']) {
        const move=button(`Move ${label} ${direction}`);
        for(let parent=move.parent;parent;parent=parent.parent) expect(parent.props.accessible).not.toBe(true);
      }
    }
    expect(button('Move Identity Card up')).toBeDisabled();
    expect(button('Move Dossier down')).toBeDisabled();
    expect(screen.queryByLabelText('Hide Identity Card')).toBeNull();
    await press('Move Stamps down');
    expect(button('Move Stamps up').props.accessibilityValue?.text).toBe('5 of 5');
    await press('Show Dossier');
    await press('Hide Stamps');
    await press(save);
    await waitFor(() => expect(writes).toEqual([{passportSectionOrder:moved,passportHiddenSections:['stamps']}]));
    if (surface==='sheet') expect(saved).toHaveBeenCalledWith(moved,['stamps']);
    else {
      expect(await screen.findByText('Saved')).toBeTruthy();
      expect(markProfileStale).toHaveBeenCalledTimes(1);
    }
  });
  it('keeps a draft through a parent redraw and prevents changes while the save is pending', async () => {
    const ui=await open();
    let release!:(r:Response) => void;
    respond=() => new Promise(done => {release=done;});
    await press('Hide Stamps');
    await ui.rerender(editor());
    expect(button('Show Stamps')).toBeEnabled();
    const saveButton = button(save);
    await act(async () => { void fireEvent.press(saveButton); void fireEvent.press(saveButton); });
    await waitFor(() => expect(writes.length).toBeGreaterThan(0));
    expect(writes).toHaveLength(1);
    expect(button('Move Stamps down')).toBeDisabled();
    expect(button('Show Stamps')).toBeDisabled();
    expect(button('Reset to classic layout')).toBeDisabled();
    expect(button(save)).toBeDisabled();
    expect(saved).not.toHaveBeenCalled();
    await act(async () => release(reply({id:'one',passportSectionOrder:null,passportHiddenSections:['dossier','stamps']})));
    if(surface==='sheet') expect(close).toHaveBeenCalledTimes(1);
    else expect(await screen.findByText('Saved')).toBeTruthy();
  });
  it('reset restores the canonical order and sends explicit nulls', async () => {
    await open();
    for (let step = 0; step < 3; step++) await press('Move Stamps up');
    expect(button('Move Stamps up')).toBeDisabled();
    await press('Reset to classic layout');
    await press(save);
    expect(writes).toEqual([{passportSectionOrder:null,passportHiddenSections:null}]);
  });
  it.each(['wrong owner','wrong order','wrong hidden sections','missing fields','partial save','lost reply'])(
    'keeps a retry available after %s without claiming success', async failure => {
      await open();
      respond=body => {
        if (failure==='lost reply') throw new Error('Network request failed');
        if (failure==='missing fields') return reply({id:'one'});
        if (failure==='partial save') return reply({id:'one',...body,unsavedFields:['passportSectionOrder']});
        if (failure==='wrong owner') return reply({...body,id:'two'});
        if (failure==='wrong order') return reply({id:'one',...body,passportSectionOrder:moved});
        return reply({id:'one',...body,passportHiddenSections:null});
      };
      await press('Hide Stamps');
      await press(save);
      if (surface==='sheet') expect(Alert.alert).toHaveBeenCalled();
      else expect(screen.getByText('Retry')).toBeTruthy();
      expect(saved).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(screen.queryByText('Saved')).toBeNull();
      expect(markProfileStale).not.toHaveBeenCalled();
      expect(writes).toHaveLength(1);
      respond=body => reply({id:'one',...body});
      await press(surface === 'sheet' ? save : 'Retry');
      expect(writes).toHaveLength(2);
      if(surface==='sheet') expect(saved).toHaveBeenCalledTimes(1);
      else expect(await screen.findByText('Saved')).toBeTruthy();
    });
  it('cannot apply a late save to a new editor after changing accounts', async () => {
    const ui = await open();
    let release!: (value: Response) => void;
    respond = () => new Promise(done => { release = done; });
    await press('Move Stamps down');
    await act(async () => { void press(save); });
    await waitFor(() => expect(writes).toHaveLength(1));
    readId = mockUser = 'two';
    signIn('two');
    await ui.rerender(editor());
    expect(button('Move Stamps up').props.accessibilityValue.text).toBe('4 of 5');
    await act(async () => release(reply({id:'one',passportSectionOrder:moved,passportHiddenSections:['dossier']})));
    expect(button('Move Stamps up').props.accessibilityValue.text).toBe('4 of 5');
    expect(saved).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(markProfileStale).not.toHaveBeenCalled();
    expect(screen.queryByText('Saved')).toBeNull();
  });
  it('moves a hidden section both ways and keeps its place when shown again', async () => {
    await open();
    await press('Move Dossier up');
    await press('Move Dossier up');
    await press('Move Dossier down');
    expect(button('Move Dossier up').props.accessibilityValue.text).toBe('4 of 5');
    await press('Show Dossier');
    await press(save);
    expect(writes).toEqual([{
      passportSectionOrder:['identity','highlights','tabs','dossier','stamps'],
      passportHiddenSections:null,
    }]);
  });
  it('does not send a previous editor’s order into a different login', async () => {
    await open();
    await press('Hide Stamps');
    signIn('two');
    await press(save);
    expect(writes).toHaveLength(0);
    expect(saved).not.toHaveBeenCalled();
  });
});
it('closes the sheet without saving',async () => {
  await render(sheet());
  await press('Close passport layout');
  expect(close).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(0);
});
it('retries a read for another account without displaying their layout', async () => {
  readId='two';
  await render(<PassportLayoutScreen />);
  expect(screen.queryByLabelText('Hide Stamps')).toBeNull();
  readId='one';
  await press('Retry loading passport layout');
  expect(await screen.findByRole('button',{name:'Hide Stamps'})).toBeTruthy();
});
