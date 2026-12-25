/**
 * A code that nobody translated is shown in English, and nobody notices. So the lists are read where the server keeps
 * them, and every code in them needs words of its own in every language.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { inLanguage } from '../../../../i18n/testing/inLanguage.ts'; import { APP_LOCALES, type AppLocale } from '../../../../i18n/locales.ts';
import type { TripStructure } from '../../planning/tripDecisions.ts';

const SERVER = join(__dirname, '../../../../../../artifacts/api-server/src');
function listIn(file: string, list: RegExp): string[] {
  const found = list.exec(readFileSync(join(SERVER, file), 'utf8'))?.[1];
  if (!found) throw new Error(`${file} has no ${list}`);
  return [...found.matchAll(/["'](\w+)["']/g)].map(([, code]) => code!);
}
const RESCUE = 'domain/trips/services/TripRescue.ts'; const LIFECYCLE = 'domain/trips/services/TripLifecycle.ts';
const [rescueTo, rescueWhen] = [/ESCALATION_TARGETS = \[([^\]]+)\]/, /when: ([^}]+)\}/].map((list) => listIn(RESCUE, list)) as [string[], string[]];
const lifecycle = [/FORWARD_LIFECYCLE = \[([^\]]+)\]/, /ALTERNATIVE_LIFECYCLE = \[([^\]]+)\]/].flatMap((list) => listIn(LIFECYCLE, list));
const stageTypes = listIn('migrations/2760_trip_stages.sql', /stage_type IN \(([^)]+)\)/);
const stageStates = listIn('migrations/2760_trip_stages.sql', /state IN \(([^)]+)\)/);
const legTypes = listIn('migrations/2761_trip_legs_and_commitments.sql', /leg_type IN \(([^)]+)\)/);

const inWords = (code: string) => code.replace(/_/g, ' ').toLowerCase();
const textsIn = (node: unknown): string[] =>
  (typeof node === 'string' ? [node] : Array.isArray(node) ? node.flatMap(textsIn) : node ? textsIn((node as { children?: unknown }).children) : []);

/** Every kind of stage, in every state, with every kind of way onward. */
const STRUCTURE: TripStructure = {
  tripId: 'trip-1', commitments: [], planAttendance: [], outcomes: [], orphanedLegs: [], orphanedCommitments: [], orphanedAttendance: [],
  stages: stageTypes.map((stageType, i) => ({
    id: `s${i}`, stageType, state: stageStates[i % stageStates.length]!, sequence: i + 1, placeId: null, cityId: 'c', timezone: 'Asia/Ho_Chi_Minh',
    startsAt: null, endsAt: null, legsFrom: i === 0 ? legTypes.map((_, n) => `l${n}`) : [], legsTo: [], commitmentIds: [],
  })),
  legs: legTypes.map((legType, n) => ({ id: `l${n}`, fromStageId: 's0', toStageId: 's1', legType, startsAt: null, endsAt: null, sourceRef: null })),
};

/** What Spanish and French spell as the code does. */
const SAME_WORD: Partial<Record<AppLocale, { lifecycle?: string[]; stages?: string[] }>> = { es: { lifecycle: ['IDEA'] }, fr: { stages: ['transit', 'excursion', 'train', 'bus', 'ferry'] } };

describe.each(APP_LOCALES.filter((one) => one !== 'en'))('the codes of a trip in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../../disruption/tripRescue.ts') as typeof import('../../disruption/tripRescue.ts'),
    ...require('../../lifecycle/tripLifecycle.ts') as typeof import('../../lifecycle/tripLifecycle.ts'),
    ...require('../../../../components/trip/TripStageSpineCard.tsx') as typeof import('../../../../components/trip/TripStageSpineCard.tsx'),
  }));

  it('have words in a rescue plan and for where a trip stands', () => {
    const { escalationLine, lifecycleLabel } = app(); const contact = (to: string, when = 'now') => escalationLine({ to, when, why: '' } as Parameters<typeof escalationLine>[0]).toLowerCase();
    const stands = (state: string) => lifecycleLabel({ tripId: 't', lifecycle: state, reason: null, unread: [], storedStatus: null });
    expect(rescueTo.filter((to) => contact(to).includes(inWords(to)))).toEqual([]);
    expect(new Set(rescueWhen.map((when) => contact(rescueTo[0]!, when))).size).toBe(rescueWhen.length); // one it does not know is "now"
    expect(lifecycle.filter((state) => stands(state).toLowerCase() === inWords(state))).toEqual(SAME_WORD[locale]?.lifecycle ?? []);
    expect([rescueTo.length, rescueWhen.length, lifecycle.length]).toEqual([9, 3, 13]); // or the lists were not read
  });

  it('have words on the card of the stages', async () => {
    const { TripStageSpineCard, render, screen } = app();
    await render(<TripStageSpineCard tripId="trip-1" load={async () => ({ state: 'ok', structure: STRUCTURE })} />);
    await screen.findByTestId('trip-spine-card');
    const words = textsIn(screen.toJSON()).join(' | ');
    expect([...stageTypes, ...stageStates, ...legTypes].filter((code) => new RegExp(`\\b${code}\\b`).test(words))).toEqual(SAME_WORD[locale]?.stages ?? []);
    expect(words.split(' | ').length).toBeGreaterThan(stageTypes.length + legTypes.length); // they are all there
  });
});
