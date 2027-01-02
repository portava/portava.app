import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { captureMessagingOwnerRequest } from '../../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../../services/ownedApiRequest.ts';
import { invalidateDiscoveryCaches } from '../../../../services/discoveryViewerScope.ts';
import { TrailDetailView } from '../TrailDetailView.tsx';
import { TrailLayoutEditor } from '../TrailLayoutEditor.tsx';

// The library's own stand-in, with every other export kept.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));

jest.mock('../../../../services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../../services/messagingOwnerRequest'), captureMessagingOwnerRequest: jest.fn(),
}));
jest.mock('../../../../services/ownedApiRequest', () => ({
  ...jest.requireActual('../../../../services/ownedApiRequest'), fetchOwnedApi: jest.fn(),
}));
const id = (n: number) => 'af000000-0000-4000-8000-' + String(n).padStart(12, '0');
const head = { layout: id(3), trail_version: '2030-05-01T10:00:00.123456+00:00', can_edit: true,
  editable_stops: [{ id: id(5), name: 'Station' }, { id: id(6), name: 'Market' }] };
const fetchLayout = jest.mocked(fetchOwnedApi);
const response = (body: object, status = 200) => ({ ok: status === 200, status, json: async () => body });
const published = jest.fn();
beforeEach(() => {
  published.mockClear();
  fetchLayout.mockReset();
  jest.mocked(captureMessagingOwnerRequest).mockImplementation(() => {
    let active = true;
    return { ownerId: id(1), sessionId: id(2), isCurrent: () => active, invalidate: () => { active = false; } };
  });
});
async function edit() {
  await render(<TrailLayoutEditor trailId={id(9)} onPublished={published}/>);
  await fireEvent.press(await screen.findByText('Edit Trail stops'));
}
it('publishes the chosen canonical places in order and reconciles a lost reply using the stored revision', async () => {
  fetchLayout.mockResolvedValueOnce(response(head))
    .mockResolvedValueOnce(response({ stops: [{ id: id(7), name: 'Garden', city: 'Tokyo' }] }))
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockImplementationOnce(async () => response({ ...head, layout: (fetchLayout.mock.calls[2]![1]?.body as { id: string }).id }));
  await edit();
  await fireEvent.press(screen.getByLabelText('Remove stop 1'));
  expect(screen.getByRole('button', { name: 'Publish Trail stops' })).toBeDisabled();
  await fireEvent.press(screen.getByText('Add a public place'));
  expect(screen.getByRole('button', { name: 'Find public places' })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('Public place name'), 'Garden');
  await fireEvent.press(screen.getByText('Find public places'));
  await fireEvent.press(await screen.findByText('Garden, Tokyo'));
  expect(fetchLayout.mock.calls[1]?.[0]).toBe('/api/v1/discovery/trails/' + id(9) + '/itinerary/stops?q=Garden');
  await fireEvent.press(screen.getByLabelText('Move stop 2 earlier'));
  await fireEvent.press(screen.getByText('Publish Trail stops'));
  expect(await screen.findByText('Trail stops published.')).toBeTruthy();
  expect(fetchLayout.mock.calls[2]).toEqual(['/api/v1/discovery/trails/'+id(9)+'/itinerary',expect.objectContaining({
    method:'POST',body:{id:expect.any(String),replaces:head.layout,trail_version:head.trail_version,places:[id(7),id(6)]},
  })]);
  expect(fetchLayout.mock.calls.filter(([,o])=>o?.method==='POST')).toHaveLength(1);
  expect(published).toHaveBeenCalledTimes(1);
});
it('reloads a conflicting or concealed itinerary and requires a fresh edit', async () => {
  fetchLayout.mockResolvedValueOnce(response(head)).mockResolvedValueOnce(response({},409))
    .mockResolvedValueOnce(response({...head,layout:id(8),editable_stops:null}));
  await edit();
  await fireEvent.press(screen.getByLabelText('Move stop 1 later'));
  await fireEvent.press(screen.getByText('Publish Trail stops'));
  expect(await screen.findByText('Review the current stops before editing again.')).toBeTruthy();
  await fireEvent.press(screen.getByText('Edit Trail stops'));
  expect(screen.queryByText(/Station|Market/)).toBeNull();
  expect(screen.getByRole('button',{name:'Publish Trail stops'})).toBeDisabled();
});
it('clears an open editor on account change and conceals it from a reader',async()=>{
  fetchLayout.mockResolvedValueOnce(response(head)).mockResolvedValueOnce(response({...head,can_edit:false,editable_stops:null}));
  await edit();
  await act(async()=>{invalidateDiscoveryCaches();});
  await waitFor(()=>expect(fetchLayout).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/Station|Market|Edit Trail stops|Publish Trail stops/)).toBeNull();
});

it('opens the editor from a focused Trail detail and revokes the old review choices after publishing', async () => {
  let savedId = head.layout;
  fetchLayout.mockImplementation(async (path, options) => {
    if (path.endsWith('/whole-selection')) return response({ reviews: [] });
    if (options?.method === 'POST') savedId = (options.body as { id: string }).id;
    return response({ ...head, layout: savedId });
  });
  const empty = jest.fn().mockResolvedValue({ state: 'ok', data: [] });
  const trail = { id: id(9), slug: 'market', title: 'Market walk', description: '', destination: 'Tokyo',
    parentTrailId: null, lifecycle: 'active', createdAt: head.trail_version };
  await render(<TrailDetailView visible trailId={trail.id} onNavigate={jest.fn()} loadModules={empty} loadRelated={empty}
    loadTrail={jest.fn().mockResolvedValue({ state: 'ok', data: { trail, status: 'healthy', memberCount: 1 } })}
    loadFollow={jest.fn().mockResolvedValue({ state: 'ok', data: false })}/>);
  await fireEvent.press(await screen.findByText('Edit Trail stops'));
  await fireEvent.press(screen.getByLabelText('Move stop 1 later'));
  await fireEvent.press(screen.getByText('Publish Trail stops'));
  expect(await screen.findByText('Trail stops published.')).toBeTruthy();
  await waitFor(() => expect(fetchLayout.mock.calls.filter(([path]) => path.endsWith('/whole-selection'))).toHaveLength(2));
});

it('requires fresh public stops if one is withdrawn between publication and reread', async () => {
  fetchLayout.mockResolvedValueOnce(response(head)).mockResolvedValueOnce(response({}))
    .mockImplementationOnce(async () => response({ ...head, editable_stops: null,
      layout: (fetchLayout.mock.calls[1]![1]?.body as { id: string }).id }));
  await edit();
  await fireEvent.press(screen.getByText('Publish Trail stops'));
  expect(await screen.findByText('Review the current stops before editing again.')).toBeTruthy();
  expect(screen.queryByText('Trail stops published.')).toBeNull();
});

it('ignores a delayed search after the editor changes the name', async () => {
  let release!: (value: ReturnType<typeof response>) => void;
  fetchLayout.mockResolvedValueOnce(response(head)).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await edit();
  await fireEvent.press(screen.getByText('Add a public place'));
  await fireEvent.changeText(screen.getByLabelText('Public place name'), 'Garden');
  await fireEvent.press(screen.getByText('Find public places'));
  await fireEvent.changeText(screen.getByLabelText('Public place name'), 'Library');
  await act(async () => { release(response({ stops: [{ id: id(7), name: 'Garden', city: 'Tokyo' }] })); });
  expect(screen.queryByText('Garden, Tokyo')).toBeNull();
});

it('supports repeated visits and requires removing a stop before adding a seventeenth', async () => {
  const visits = Array.from({ length: 16 }, () => ({ id: id(6), name: 'Market' }));
  fetchLayout.mockResolvedValueOnce(response({ ...head, editable_stops: visits }));
  await edit();
  expect(screen.getByText('16. Market')).toBeTruthy();
  expect(screen.queryByText('Add a public place')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Remove stop 1'));
  expect(screen.getByText('Add a public place')).toBeTruthy();
});
