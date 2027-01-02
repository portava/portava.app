import { stillUnsent, type UnsentLocation } from '../activeLocation.unsent.ts';

const AT = Date.UTC(2026, 0, 1, 12);
/** A time, in seconds after the decision. */
const after = (seconds: number) => new Date(AT + seconds * 1_000).toISOString();
const MINUTE = 60, HOUR = 3_600;

const none = { manualCity: null, manualCountry: null };
const lima = { manualCity: 'Lima', manualCountry: 'Peru' };
const porto = { manualCity: 'Porto', manualCountry: 'Portugal' };
const city = { at: AT, body: { source: 'manual_city' as const, ...porto } };
const fix = { lat: 41, lng: -8 };

type Row = NonNullable<Parameters<typeof stillUnsent>[1]['row']>;
type Case = [what: string, row: Row | null, stands: boolean, more?: { kept?: UnsentLocation; permission?: string; aheadMs?: number }];

describe('a withdrawal', () => {
  it.each<Case>([
    ['nothing is known on the server', null, true],
    ['no position is there', { coords: null, lastKnownAt: after(HOUR) }, true],
    ['the position is older', { coords: fix, lastKnownAt: after(-MINUTE) }, true],
    ['the position is hardly newer', { coords: fix, lastKnownAt: after(9) }, true],
    ['the position is newer', { coords: fix, lastKnownAt: after(MINUTE) }, false],
    ['the position has no time', { coords: fix, updatedAt: after(HOUR) }, true],
    ['the position is newer only because the clock of the server is ahead', { coords: fix, lastKnownAt: after(HOUR) }, true, { aheadMs: HOUR * 1_000 }],
    ['the position is newer only because the clock of the server is behind', { coords: fix, lastKnownAt: after(-1) }, true, { aheadMs: -HOUR * 1_000 }],
    ['the newer position is of this phone, which may not locate any more', { coords: fix, coordsPrecision: 'precise', lastKnownAt: after(HOUR) }, true, { permission: 'denied' }],
    ['the newer position is of this phone, which may locate again', { coords: fix, coordsPrecision: 'precise', lastKnownAt: after(HOUR) }, false],
    ['the newer position is of another phone', { coords: fix, coordsPrecision: 'approximate', lastKnownAt: after(HOUR) }, false, { permission: 'denied' }],
    ['a city was chosen later', { ...lima, manualSelectedAt: after(HOUR), updatedAt: after(HOUR) }, true],
  ])('%s', (_what, row, stands, { permission = 'granted', aheadMs = 0 } = {}) => {
    expect(stillUnsent({ withdrawnAt: AT }, { row, aheadMs }, permission)).toEqual(stands ? { withdrawnAt: AT } : {});
  });
});

describe('a city', () => {
  const beside = { kept: { withdrawnAt: AT - 1_000, city } };
  const afterClearing = { kept: { city: { ...city, earlier: [none] } } };
  const afterOwnSave = { kept: { city: { ...city, savedAt: AT + 5 * MINUTE * 1_000 } } };
  const afterLima = { kept: { city: { ...city, earlier: [lima] } } };
  it.each<Case>([
    ['nothing is known on the server', null, true],
    ['the server has it', { ...porto, manualSelectedAt: after(1) }, false],
    ['another city is older', { ...lima, manualSelectedAt: after(-MINUTE), updatedAt: after(HOUR) }, true],
    ['another city is newer', { ...lima, manualSelectedAt: after(MINUTE) }, false],
    ['another city is newer only by the clock of the server', { ...lima, manualSelectedAt: after(HOUR) }, true, { aheadMs: HOUR * 1_000 }],
    ['the earlier choice of this phone looks newer', { ...lima, manualSelectedAt: after(HOUR) }, true, afterLima],
    ['a position was measured later', { ...none, source: 'gps_fresh', coords: fix, lastKnownAt: after(MINUTE), updatedAt: after(MINUTE) }, false],
    ['nothing happened since', { ...none, source: 'none', updatedAt: after(-MINUTE) }, true],
    ['the city was cleared later', { ...none, source: 'manual_city', manualSelectedAt: after(-HOUR), updatedAt: after(MINUTE) }, false],

    ['an older position arrived late', { ...none, source: 'gps_fresh', coords: fix, lastKnownAt: after(-MINUTE), updatedAt: after(MINUTE) }, true],
    ['the withdrawal arrived late', { ...none, source: 'none', updatedAt: after(MINUTE) }, true, beside],
    ['an earlier clearing arrived late', { ...none, source: 'manual_city', updatedAt: after(MINUTE) }, true, afterClearing],

    ['cleared long after, with a position there', { ...none, source: 'gps_cached', lastKnownAt: after(-MINUTE), updatedAt: after(5 * MINUTE) }, false],
    ['cleared long after, beside a withdrawal', { ...none, source: 'none', updatedAt: after(5 * MINUTE) }, false, beside],
    ['cleared long after an earlier clearing', { ...none, source: 'none', updatedAt: after(5 * MINUTE) }, false, afterClearing],
    ['chosen and cleared later, with a position there', { ...none, source: 'gps_fresh', manualSelectedAt: after(MINUTE), updatedAt: after(MINUTE) }, false],
    ['chosen and cleared later, beside a withdrawal', { ...none, source: 'none', manualSelectedAt: after(MINUTE), updatedAt: after(MINUTE) }, false, beside],
    ['chosen and cleared later, after an earlier clearing', { ...none, source: 'none', manualSelectedAt: after(MINUTE), updatedAt: after(MINUTE) }, false, afterClearing],

    ['the withdrawal of this phone was confirmed since', { ...none, source: 'none', updatedAt: after(5 * MINUTE) }, true, afterOwnSave],
    ['cleared after the withdrawal of this phone was confirmed', { ...none, source: 'none', updatedAt: after(6 * MINUTE) }, false, afterOwnSave],
    ['chosen and cleared later, before the withdrawal of this phone was confirmed', { ...none, source: 'none', manualSelectedAt: after(MINUTE), updatedAt: after(5 * MINUTE) }, false, afterOwnSave],
  ])('%s', (_what, row, stands, { kept = { city }, permission = 'granted', aheadMs = 0 } = {}) => {
    const { city: left, withdrawnAt } = stillUnsent(kept, { row, aheadMs }, permission);
    expect(left).toEqual(stands ? kept.city : undefined);
    expect(withdrawnAt).toBe(kept.withdrawnAt); // it does not go with the city
  });
});
