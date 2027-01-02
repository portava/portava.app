import * as store from 'expo-secure-store';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { updatePreferences, trustedBrowserOrigin } from '../browserPreferences.ts';
import { defaults, recordVisit } from '../browserTools.ts';

// NOTE: stand in for the OS keychain to inspect exactly what is persisted per account.
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1 }));
const keys = new Map<string,string>();
const site = 'https://example.org';
const entry = site + '/menu?token=private#section';
const data = () => JSON.parse(keys.get('rumazi.browser.v1.a')!);
beforeEach(() => {
  keys.clear();
  setDiscoveryViewerFromSession(null);
  setDiscoveryViewerFromSession('a');
  jest.mocked(store.getItemAsync).mockImplementation(async key => keys.get(key) ?? null);
  jest.mocked(store.setItemAsync).mockImplementation(async (key, value) => { keys.set(key, value); });
});
it('does not persist a visit by default and isolates exact trusted origins per account', async () => {
  await updatePreferences('a', p => recordVisit(p, entry, 'Cafe'));
  expect(keys.size).toBe(0);
  await updatePreferences('a', p => ({ ...p, trusted: [site] }));
  expect(trustedBrowserOrigin(site)).toBe(true);
  expect(trustedBrowserOrigin(site + '.other.org')).toBe(false);
  setDiscoveryViewerFromSession('b');
  expect(trustedBrowserOrigin(site)).toBe(false);
  await expect(updatePreferences('a', defaults)).rejects.toThrow();
  await updatePreferences('b');
  expect(trustedBrowserOrigin(site)).toBe(false);
  setDiscoveryViewerFromSession('a');
  await updatePreferences('a');
  expect(trustedBrowserOrigin(site)).toBe(true);
});
it('keeps opt-ins independent and clears earlier queued writes', async () => {
  await updatePreferences('a', p => ({ ...p, history: true, ads: true }));
  await updatePreferences('a', p => recordVisit(p, entry, 'Restaurant'));
  expect(JSON.stringify(data())).not.toContain('private');
  expect(data().visits[0].url).toBe(site + '/menu');
  expect(data().interests.food).toBeDefined();
  await Promise.all([
    updatePreferences('a', p => recordVisit(p, site + '/lunch', 'Restaurant')),
    updatePreferences('a', p => ({ ...p, history: false })),
  ]);
  expect(data().visits).toEqual([]);
  expect(data().interests.food).toBeDefined();
  await updatePreferences('a', p => ({ ...p, ads: false }));
  expect(data()).toEqual(defaults());
});
it('never activates a routing preference if the secure write fails', async () => {
  jest.mocked(store.setItemAsync).mockRejectedValueOnce(new Error('locked'));
  await expect(updatePreferences('a', p => ({ ...p, trusted: [site] }))).rejects.toThrow('locked');
  expect(trustedBrowserOrigin(site)).toBe(false);
});
