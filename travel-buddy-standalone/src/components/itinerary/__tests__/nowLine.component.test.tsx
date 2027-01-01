/**
 * The line "Now" in the plan of today: it moves past a plan that begins while the page is open.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { TimelineView } from '../TimelineView.tsx';

// NOTE: stub: only the rows that lead somewhere use it.
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() }, useFocusEffect: () => {} }));

const at = (hour: number) => new Date(2026, 8, 10, hour, 0).toISOString();
const plan = (id: string, title: string, hour: number | null) => ({
  id, tripId: 'trip', creatorId: 'me', title, category: 'activity', status: 'confirmed', sourceType: 'manual', sourceId: null, dayDate: '2026-09-10',
  startsAt: hour === null ? null : at(hour), endsAt: null, timeKind: 'moment', timeZone: null, locationName: null, notes: null, sortOrder: 0,
  visibility: 'members', lat: null, lng: null, locationIsPrivate: false, warnings: [], createdAt: at(1), updatedAt: at(1),
}) as any;
const timeline = (items: any[]) => (
  <TimelineView buckets={[{ key: '2026-09-10', items }]} tripId="trip" currentUserId="me" isOwner canEdit onItemPress={jest.fn()} onEditPress={jest.fn()} onItemsChanged={jest.fn()} />
);
const order = () => {
  const found: string[] = [];
  const walk = (node: any) => {
    if (typeof node === 'string') { if (['Now', 'Breakfast', 'Museum', 'Dinner'].includes(node)) found.push(node); return; }
    for (const child of node?.children ?? []) walk(child);
  };
  walk({ children: [screen.toJSON()].flat() });
  return found;
};
beforeEach(() => { jest.useFakeTimers({ now: new Date(2026, 8, 10, 10, 0) }); });
afterEach(() => { jest.useRealTimers(); });

it('stands between what was and what comes, and moves on when the next plan begins', async () => {
  await render(timeline([plan('a', 'Breakfast', 8), plan('b', 'Museum', 11), plan('c', 'Dinner', 19)]));
  expect(order()).toEqual(['Breakfast', 'Now', 'Museum', 'Dinner']);
  await act(async () => { await jest.advanceTimersByTimeAsync(61 * 60_000); });
  expect(order()).toEqual(['Breakfast', 'Museum', 'Now', 'Dinner']);
  await act(async () => { await jest.advanceTimersByTimeAsync(9 * 3600_000); });
  expect(order()).toEqual(['Breakfast', 'Museum', 'Dinner', 'Now']);
});

it('is not there while no plan of the day has a time', async () => {
  await render(timeline([plan('a', 'Museum', null)]));
  expect(order()).toEqual(['Museum']);
});
