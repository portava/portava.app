/** A picture that was reported stays reported while its sheet closes and opens again; everything else can still be reported. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ImageReportSheet } from '../ImageReportSheet.tsx';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'token' }));

const sent: string[] = [];
let status = 201;
const realFetch = global.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  sent.length = 0; status = 201;
  global.fetch = (async (_: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body)).imageUrl); return { ok: status < 300, status, json: async () => ({}) }; }) as never;
});
afterEach(() => { jest.useRealTimers(); global.fetch = realFetch; process.env.EXPO_PUBLIC_API_BASE_URL = base; });

const sheet = (picture: string, visible = true) => <ImageReportSheet visible={visible} onClose={() => {}} placeId="p1" imageUrl={picture} />;
const report = async () => { await act(async () => { fireEvent.press(screen.getByTestId('image-report-reason-btn')); await jest.advanceTimersByTimeAsync(1); }); };
/** Closes it, waits until it is back at its first step, and opens it again. */
const again = async (picture: string) => {
  await fireEvent.press(screen.getByTestId(screen.queryByTestId('image-report-done') ? 'image-report-done' : 'image-report-close'));
  await screen.rerender(sheet(picture, false));
  await act(async () => { await jest.advanceTimersByTimeAsync(400); });
  await screen.rerender(sheet(picture));
};

it('the same picture is reported once, also after the sheet was closed and opened again', async () => {
  await render(sheet('a.jpg'));
  await report();
  expect(screen.getByTestId('image-report-confirmation')).toBeTruthy();
  await again('a.jpg');
  expect(screen.getByTestId('image-report-reason-btn')).toBeDisabled();
  expect(screen.getByText('You already reported this picture. Thank you.')).toBeTruthy();
  await report();
  expect(sent).toEqual(['a.jpg']);
});

it('does not tell the next account on this phone what was reported before, and lets it report the same picture', async () => {
  setDiscoveryViewerFromSession('ann');
  await render(sheet('d.jpg'));
  await report();
  await act(async () => { setDiscoveryViewerFromSession('ben'); });
  await again('d.jpg');
  expect(screen.getByTestId('image-report-reason-btn')).toBeEnabled();
  expect(screen.queryByText('You already reported this picture. Thank you.')).toBeNull();
  await report();
  expect(sent).toEqual(['d.jpg', 'd.jpg']);
  setDiscoveryViewerFromSession(null);
});

it('another picture, and a report that failed, can still be sent', async () => {
  status = 500;
  await render(sheet('b.jpg'));
  await report();
  expect(screen.queryByTestId('image-report-confirmation')).toBeNull();
  await again('b.jpg');
  status = 201;
  await report();
  expect(sent).toEqual(['b.jpg', 'b.jpg']);
  await again('c.jpg');
  await report();
  expect(sent).toEqual(['b.jpg', 'b.jpg', 'c.jpg']);
});
