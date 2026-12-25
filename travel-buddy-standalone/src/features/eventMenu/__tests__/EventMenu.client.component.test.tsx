import React from 'react';
import * as owned from '../../../services/ownedApiRequest.ts';
import { act, render, screen, fireEvent, within, waitFor } from '@testing-library/react-native';
import { request } from 'node:http';
import { writeFileSync } from 'node:fs';
import { EventSession } from '../EventSession.tsx';
import { minorAmount, displayAmount, type Scope } from '../api.ts';
import CompassSettings from '../../../../app/compass-settings.tsx';
import { fetchCityEvents } from '../../../hooks/cityPulseUtils.ts';
import { recordCardEvidence } from '../../../services/eventMenuEvidence.ts';
import { observeEventCard } from '../observeEventCard.ts';
import { requestRoundTripFare } from '../../../services/routePlan.ts';
import { getEvent, getEventsNearTrip, saveEvent, addEventToTrip } from '../../../services/events.ts';

// Real client serializers, controls and owned request transport. A local
// NOTE: the fixture supplies both account identity and bearer for the loopback server.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  captureMessagingOwnerRequest: () => ({
    ownerId: 'fixture-viewer',
    sessionId: 'fixture-device',
    isCurrent: () => true,
  }),
  messagingOwnerToken: async () => process.env.EVENT_MENU_CLIENT_TOKEN,
}));
// NOTE: use only the local fixture bearer for ordinary event reads.
jest.mock('../../../services/apiToken.ts', () => ({
  freshToken: async () => process.env.EVENT_MENU_CLIENT_TOKEN,
}));
// NOTE: simulate configured native auth without initializing a remote client.
jest.mock('../../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

it('preserves exact currency units and rejects unrepresentable budgets', () => {
  expect(minorAmount('9.50', 'USD')).toBe(950);
  expect(minorAmount('9,50', 'USD')).toBe(950); // the keypad of a phone has a point or a comma
  expect(minorAmount('1,250', 'USD')).toBe(125000); expect(() => minorAmount('1,2,3', 'USD')).toThrow(); // dollars have no third decimal: these are thousands (i18n/typedNumbers.ts), and the other is no number
  expect(minorAmount('900', 'JPY')).toBe(900);
  expect(minorAmount('0.125', 'KWD')).toBe(125);
  expect(displayAmount(125, 'KWD')).toBe('0.125');
  expect(() => minorAmount('1.1', 'JPY')).toThrow();
  expect(() => minorAmount('9007199254740992', 'USD')).toThrow();
  // The server's decimals, whatever the device's Intl says of them: an iPhone 2 for IDR, Node and new browsers 0.
  expect(minorAmount('150000', 'IDR')).toBe(15000000);
  expect(displayAmount(15000000, 'IDR')).toBe('150000.00');
});

if (process.env.EVENT_MENU_CLIENT_PORT)
  it('saves, recovers and replaces both sessions and grants and withdraws through Compass', async () => {
    const port = Number(process.env.EVENT_MENU_CLIENT_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('Expected a loopback fixture port.');
    const origin = 'https://event-menu-fixture.invalid';
    const original = global.fetch;
    const token = process.env.EVENT_MENU_CLIENT_TOKEN!;
    const tripId = process.env.EVENT_MENU_CLIENT_TRIP!;
    const inst = new Date((Number(process.env.EVENT_MENU_CLIENT_CLOCK) + 2400) * 1000).toISOString();
    const menuBodies: string[] = [];
    const detailReceipts = new Map<string, string>();
    let loseSave = true;
    let unavailableConsent = '';
    // Only replace the native network implementation. Even a malformed client
    // request cannot leave loopback. URL, method, bearer and body go to Express.
    global.fetch = (async (input, options = {}) => {
      const url = new URL(String(input));
      if (url.origin !== origin || !url.pathname.startsWith('/api/'))
        throw new Error('Unexpected fixture target ' + url.pathname);
      // Only the global settings read is synthetic. The editor and consent
      // requests for both surfaces always use the mounted HTTP owners.
      if (url.pathname === '/api/compass/settings' && options.method === 'GET')
        return new Response(JSON.stringify({stored: true, settings: {
          use_location: false, use_chosen_city: true, use_trip_data: true, use_saved_items: true,
          use_history: true, show_buddy_recommendations: false, show_people_recommendations: false,
          allow_smart_notifications: false,
        }}));
      const receipt = (options.headers as Record<string,string> | undefined)?.['x-event-menu-response'];
      if (receipt && options.method === undefined) detailReceipts.set(url.pathname, receipt);
      if (
        unavailableConsent &&
        url.pathname.endsWith('/' + unavailableConsent + '/consent') &&
        options.method !== 'POST'
      ) {
        unavailableConsent = '';
        throw new Error('Fixture interrupted the status read');
      }
      return new Promise<Response>((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port,
            path: url.pathname.slice(4) + url.search,
            method: options.method ?? 'GET',
            headers: options.headers as Record<string, string>,
          },
          (res) => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', (part) => {
              raw += part;
            });
            res.on('end', () => {
              if (res.statusCode === 200 && (url.pathname === '/api/events' || url.pathname === '/api/events/near-trip/' + tripId)) {
                menuBodies.push(raw);
              }
              if (
                loseSave &&
                options.method === 'POST' &&
                url.pathname.endsWith('/session') &&
                res.statusCode === 200
              ) {
                loseSave = false;
                reject(new Error('Fixture dropped the committed response'));
                return;
              }
              resolve({
                ok: (res.statusCode ?? 500) < 300,
                status: res.statusCode,
                url: url.href,
                redirected: false,
                json: async () => JSON.parse(raw),
              } as Response);
            });
          },
        );
        req.on('error', reject);
        req.end(options.body as string | undefined);
      });
    }) as typeof fetch;
    try {
      for (const surface of ['pulse', 'trip_planning'] as const) {
        const scope: Scope =
          surface === 'pulse' ? { surface, city: 'Tokyo' } : { surface, city: 'Tokyo', tripId };
        const label = surface === 'pulse' ? 'Pulse' : 'Trips/Plan';
        const pairs: [string,string,string][] = JSON.parse(process.env.EVENT_MENU_CLIENT_STOP_PAIRS!);
        async function menu() {
          await requestRoundTripFare(...pairs[surface === 'pulse' ? 0 : 1]);
          if (surface === 'pulse')
            expect((await fetchCityEvents(origin, token, 'Tokyo', 'tokyo')).events.length).toBeGreaterThan(0);
          else expect((await getEventsNearTrip(tripId)).ok).toBe(true);
        }
        let refresh: Promise<void> | undefined;
        const form = () =>
          render(
            <EventSession
              scope={scope}
              zone="UTC"
              onPublished={() => {
                refresh = menu();
              }}
            />,
          );
        let view = await form();
        await fireEvent.press(screen.getByLabelText('Event preferences'));
        await fireEvent.press(await screen.findByLabelText('Station plaza'));
        await fireEvent.changeText(screen.getByTestId('event-menu-end-date'), inst.slice(0, 10));
        await fireEvent.changeText(screen.getByTestId('event-menu-end-time'), inst.slice(11, 16));
        await fireEvent.changeText(screen.getByLabelText('Currency code'), 'USD');
        await fireEvent.changeText(screen.getByLabelText('Total budget including travel'), '10.00');
        await fireEvent.changeText(screen.getByLabelText('Party size'), '2');
        await fireEvent.changeText(screen.getByLabelText('Interests (optional)'), 'food');
        await act(async () => { await fireEvent.press(screen.getByLabelText('Save event preferences')); });
        await screen.findByText('Event preferences saved.');
        await refresh;
        await view.unmount();

        // Reopening the screen recovers the server-owned predecessor and terms.
        view = await form();
        await fireEvent.press(screen.getByLabelText('Event preferences'));
        await screen.findByText('Starting from Station plaza');
        expect(screen.getByLabelText('Total budget including travel').props.value).toBe('10.00');
        await fireEvent.changeText(screen.getByLabelText('Total budget including travel'), '9.50');
        await act(async () => { await fireEvent.press(screen.getByLabelText('Save event preferences')); });
        await screen.findByText('Event preferences saved.');
        await refresh;
        await view.unmount();

        unavailableConsent = surface;
        view = await render(<CompassSettings />);
        const reload = await screen.findByLabelText('Reload ' + label + ' consent');
        expect(screen.queryByLabelText('Allow ' + label + ' history')).toBeNull();
        await fireEvent.press(reload);
        const allow = await screen.findByLabelText('Allow ' + label + ' history');
        expect(allow.props.accessibilityState.disabled).toBe(true);
        const card = screen.getByTestId('event-consent-' + surface);
        await fireEvent.press(within(card).getByLabelText('7 days'));
        await act(async () => { await fireEvent.press(screen.getByLabelText('Allow ' + label + ' history')); });
        await screen.findByLabelText('Withdraw ' + label + ' consent');
        await menu();
        await view.unmount();
        view = await render(<CompassSettings />);
        const withdraw = await screen.findByLabelText('Withdraw ' + label + ' consent');
        await act(async () => { await fireEvent.press(withdraw); });
        await waitFor(() =>
          expect(
            within(screen.getByTestId('event-consent-' + surface)).getByText('History sharing is off'),
          ).toBeTruthy(),
        );
        await menu();
        await view.unmount();
      }
      // Deliver native viewport transitions for an item from each actual
      // response, then use the same mutation services as the detail screen.
      for (const [index,body] of [menuBodies[3],menuBodies[7]].entries()) {
        const list=JSON.parse(body) as {evidenceResponse:string;events:{id:string}[]};
        const item=list.events.map(row=>row.id).sort()[index];
        const originalObserver=globalThis.IntersectionObserver;
        const element={} as Element;
        let notify!: (entries:Partial<IntersectionObserverEntry>[])=>void;
        let pending:Promise<boolean>|undefined;
        try {
          globalThis.IntersectionObserver=class {
            constructor(callback:typeof notify, options: IntersectionObserverInit){
              expect(options.threshold).toEqual([0, Number.EPSILON]);
              notify=callback;
            }
            observe(){} disconnect(){}
          } as unknown as typeof IntersectionObserver;
          const stop=observeEventCard(element,visible=>{if (visible) pending=recordCardEvidence(item,list.evidenceResponse,'visible_impression');});
          notify([{target:element,isIntersecting:false,intersectionRatio:0}]);
          notify([{target:element,isIntersecting:true,intersectionRatio:0}]);
          expect(pending).toBeUndefined();
          notify([{target:element,isIntersecting:true,intersectionRatio:0.5}]);
          expect(await pending).toBe(true);
          stop();
        } finally {globalThis.IntersectionObserver=originalObserver;}
        expect(await getEvent(item,list.evidenceResponse)).toMatchObject({ok:true});
        expect(detailReceipts.get('/api/events/'+item)).toBe(list.evidenceResponse);
        expect(await saveEvent(item,list.evidenceResponse)).toMatchObject({ok:true});
        expect(await saveEvent(item,list.evidenceResponse)).toMatchObject({ok:true});
        expect(await addEventToTrip(item,tripId,list.evidenceResponse)).toMatchObject({ok:true});
        expect(await recordCardEvidence(item,list.evidenceResponse,'hide')).toBe(true);
      }
      expect(loseSave).toBe(false);
      expect(menuBodies).toHaveLength(8);
      if (process.env.EVENT_MENU_FIXTURE_BODIES) writeFileSync(process.env.EVENT_MENU_FIXTURE_BODIES, JSON.stringify(menuBodies));
    } finally {
      global.fetch = original;
    }
  }, 45000);

it('keeps group use private by default and waits for the saved session to confirm each change', async () => {
  const id = (n:number) => 'af000000-0000-4000-8000-'+String(n).padStart(12, '0');
  const current = {
    id:id(1), session_id:id(2), origin:id(3), origin_name:'Station', starts_s:2051222400,
    ends_s:2051229600, until_s:2051229600, party:2, budget_minor:100, currency:'USD',
    menu_size:1, interests:{}, requirements:['step_free'], hidden_ids:[],
  };
  const reply = (body:object) => ({ok:true,status:200,json:async()=>body});
  const editor = (n:number, shared:boolean) => reply({
    nextCommand:id(n+1),current:{...current,id:id(n),share_access:shared},origins:[],
  });
  const post = (n:number) => reply({command:id(n),status:'published'});
  const transport = jest.spyOn(owned,'fetchOwnedApi')
    .mockResolvedValueOnce(editor(1,false)).mockResolvedValueOnce(post(2)).mockResolvedValueOnce(editor(2,true))
    .mockResolvedValueOnce(editor(2,true)).mockResolvedValueOnce(post(3)).mockResolvedValueOnce(editor(3,false))
    .mockResolvedValueOnce(editor(3,false)).mockResolvedValueOnce(post(4)).mockResolvedValueOnce(editor(4,false));
  const published = jest.fn();
  try {
    await render(<EventSession scope={{surface:'trip_planning',city:'Tokyo',tripId:id(8)}} zone="UTC" onPublished={published}/>);
    for (const [i, expected] of ['Off','On','Off'].entries()) {
      await fireEvent.press(screen.getByLabelText('Event preferences'));
      expect(await screen.findByText(new RegExp('^'+expected+' for this session'))).toBeTruthy();
      await fireEvent.press(screen.getByLabelText('Use my requirements for group suggestions'));
      await fireEvent.press(screen.getByLabelText('Save event preferences'));
      await screen.findByText(i<2 ? 'Event preferences saved.' : 'The session changed. Reload before editing.');
      const body = transport.mock.calls[3*i+1]?.[1]?.body;
      if (i===1) expect(body).not.toHaveProperty('share_access');
      else expect(body).toMatchObject({share_access:true,requirements:['step_free']});
    }
    expect(published).toHaveBeenCalledTimes(2);
  } finally { transport.mockRestore(); }
});
