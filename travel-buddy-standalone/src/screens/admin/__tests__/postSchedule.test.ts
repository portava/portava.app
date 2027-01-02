/**
 * postSchedule.test.ts: the time of a scheduled official post is written and read on one clock, the local one.
 *
 * Run: node --import tsx/esm --test src/screens/admin/__tests__/postSchedule.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inOneHour, scheduleHint, scheduleMoment, scheduleText } from '../postSchedule.ts';

const ownZone = process.env.TZ;
after(() => { if (ownZone === undefined) delete process.env.TZ; else process.env.TZ = ownZone; });

/** One zone without summer time east of UTC, one of 45 minutes, and zones on both sides that change their clocks. */
const ZONES: Record<string, { words: string; shown: string }> = {
  UTC: { words: 'UTC', shown: '2027-01-15T09:30' },
  'Asia/Tokyo': { words: 'Tokyo time', shown: '2027-01-15T18:30' },
  'Asia/Kathmandu': { words: 'Kathmandu time', shown: '2027-01-15T15:15' },
  'Europe/Berlin': { words: 'Berlin time', shown: '2027-01-15T10:30' },
  'America/New_York': { words: 'New York time', shown: '2027-01-15T04:30' },
  'America/Los_Angeles': { words: 'Los Angeles time', shown: '2027-01-15T01:30' },
};

for (const [zone, { words, shown }] of Object.entries(ZONES)) {
  describe(`in ${zone}`, () => {
    const inZone = (name: string, body: () => void) => it(name, () => { process.env.TZ = zone; body(); });

    inZone('shows the local hour of the stored moment and reads the same moment back', () => {
      assert.equal(scheduleText('2027-01-15T09:30:00+00:00'), shown);
      assert.equal(scheduleMoment(shown), '2027-01-15T09:30:00.000Z');
    });

    inZone('gives every quarter hour back unchanged over a whole year, but for the one hour that autumn has twice', () => {
      let twice = 0;
      for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2028, 0, 1); t += 15 * 60_000) {
        const back = Date.parse(scheduleMoment(scheduleText(t))!);
        if (back === t) continue;
        assert.equal(t - back, 3600_000, new Date(t).toISOString());
        twice += 1;
      }
      const clocksChange = new Date(2027, 0, 1).getTimezoneOffset() !== new Date(2027, 6, 1).getTimezoneOffset();
      assert.equal(twice, clocksChange ? 4 : 0);
    });

    inZone('names the clock and gives an example on it, one hour ahead', () => {
      const example = scheduleHint().match(/^In your local time zone \((.*)\)\. Example: (\S+)$/)!;
      assert.equal(example[1]!.replace('Katmandu', 'Kathmandu'), words); // some engines keep the old spelling
      const ahead = Date.parse(scheduleMoment(example[2]!)!) - Date.now();
      assert.ok(ahead > 58 * 60_000 && ahead <= 60 * 60_000, String(ahead));
      assert.equal(inOneHour().length, 16);
    });

    inZone('refuses what names no moment', () => {
      for (const typed of ['', 'tomorrow', '2027-01-15', '2027-04-31T10:00', '2027-01-15T24:30', '2027-01-15T10:75', '2027-13-01T10:00']) {
        assert.equal(scheduleMoment(typed), null, typed);
      }
      for (const stored of [null, undefined, '', 'soon']) assert.equal(scheduleText(stored), '', String(stored));
    });

    inZone('keeps the zone of a moment that names one', () => {
      assert.equal(scheduleMoment('2027-01-15T18:30+09:00'), '2027-01-15T09:30:00.000Z');
      assert.equal(scheduleMoment('2027-01-15T09:30:00Z'), '2027-01-15T09:30:00.000Z');
    });
  });
}

describe('the nights on which the clocks change', () => {
  const at = (zone: string, body: () => void) => { process.env.TZ = zone; body(); };

  it('counts the same clock hour of the next day as 23 hours in spring, east and west', () => {
    const between = (a: string, b: string) => (Date.parse(scheduleMoment(b)!) - Date.parse(scheduleMoment(a)!)) / 3600_000;
    at('Europe/Berlin', () => assert.equal(between('2027-03-27T12:00', '2027-03-28T12:00'), 23));
    at('America/New_York', () => assert.equal(between('2027-03-13T12:00', '2027-03-14T12:00'), 23));
    at('Asia/Tokyo', () => assert.equal(between('2027-03-27T12:00', '2027-03-28T12:00'), 24));
  });

  it('refuses the hour that spring leaves out instead of moving the post', () => {
    at('Europe/Berlin', () => assert.equal(scheduleMoment('2027-03-28T02:30'), null));
    at('America/New_York', () => assert.equal(scheduleMoment('2027-03-14T02:30'), null));
    at('Asia/Tokyo', () => assert.equal(scheduleMoment('2027-03-28T02:30'), '2027-03-27T17:30:00.000Z'));
  });
});
