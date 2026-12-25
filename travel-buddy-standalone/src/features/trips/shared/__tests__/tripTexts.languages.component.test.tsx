/**
 * Texts of a trip that were once put together from English pieces, or borrowed from a button. Korean shows it: a wrong
 * ending, an English code or a " — " would stand in the sentence. What the server sends is sent as it sends it.
 */
import React from 'react';
import { inLanguage } from '../../../../i18n/testing/inLanguage.ts';
import type { TripPlanItem } from '../../../../types/models.ts';
import type { TripToday } from '../../today/tripToday.ts';

const TODAY = {
  nowState: { phase: 'FREE_TIME', reason: '', primaryFocus: null }, health: 'HEALTHY', healthReasons: [], currentPlan: null, unresolvedActions: [],
  nextCommitment: { id: 'c1', type: 'meeting', arriveBy: '2026-09-13T16:00:00Z', startsAt: '2026-09-13T16:00:00Z', placeId: null, mustLeaveBy: null, windowId: null },
  freeWindows: [{ id: 'w1', beginsAt: '2026-09-13T12:00:00Z', endsAt: '2026-09-13T15:20:00Z', durationMinutes: 200, certified: true, confidence: 'HIGH' }],
  crewSummary: { total: 1, accepted: 1, invited: 0, featureEnabled: false }, opportunities: { status: 'ok', items: [{ id: 'x', title: 'Chùa Linh Ứng' }, { id: 'y', title: 'Chợ Hàn' }] },
  attention: { mode: 'NORMAL', priority: [], suppression: { commercial: false, discovery: false, reason: null, detail: null } },
} as unknown as TripToday;
const MUSEUM = {
  id: 'p1', tripId: 't1', creatorId: 'me', title: 'Bảo tàng Chăm', category: 'activity', status: 'tentative', sourceType: 'manual', sourceId: null, dayDate: '2031-05-10', startsAt: null, endsAt: null,
  locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null, locationIsPrivate: false, lockType: 'optional', warnings: [], createdAt: '', updatedAt: '',
} as unknown as TripPlanItem;

describe('the texts of a trip in Korean', () => {
  const app = inLanguage('ko', () => ({
    ...require('../../opportunities/tripFreeTime.ts') as typeof import('../../opportunities/tripFreeTime.ts'),
    ...require('../../today/tripToday.ts') as typeof import('../../today/tripToday.ts'),
    ...require('../../today/tripPhase.ts') as typeof import('../../today/tripPhase.ts'),
    ...require('../../../../components/itinerary/TimelineView.tsx') as typeof import('../../../../components/itinerary/TimelineView.tsx'),
    ...require('../../../../components/layover/layoverWords.ts') as typeof import('../../../../components/layover/layoverWords.ts'),
    ...require('../../../../components/layover/LayoverPresenceIntents.tsx') as typeof import('../../../../components/layover/LayoverPresenceIntents.tsx'),
    tr: (require('../../../../i18n/index.ts') as typeof import('../../../../i18n/index.ts')).tr,
  }));
  const NO_ENGLISH = /[A-Za-z]{2}|—/;

  it('say why suggestions are held back in a sentence for each state of the trip', () => {
    const { heldBackLine } = app();
    const said = ['SAFETY_EVENT', 'AT_RISK'].map((attentionMode) => heldBackLine({ attentionMode, reading: '' }).trim());
    expect(said).toEqual(['여행 중 안전 문제가 있는 동안에는 추천을 보류해요.', '여행에 차질 위험이 있는 동안에는 추천을 보류해요.']);
  });

  it('name what could not be read and why a proposal was refused, without the names of tables or codes', () => {
    const { unreadWords, proposalRefusalWords } = app();
    expect(unreadWords(['trip_saved_places', 'location_preferences', 'trip_something_new'])).toEqual(['다음 정보를 불러오지 못해서 빼고 계산했어요: 저장한 장소, 위치를 공유하는 사람, 그 밖의 여행 정보.']);
    expect(proposalRefusalWords(['TRIP_AUTH_NOT_CREW', 'TRIP_AUTH_NOT_CREW', 'TRIP_SOMETHING_NEW', null])).toEqual(['수락된 크루만 할 수 있어요.']);
  });

  it('set the next appointment under a heading, not under the word of a button, and join free time and ideas as Korean does', () => {
    const { phaseView, todayAnswers, tr } = app();
    expect(phaseView({ ...TODAY, nowState: { phase: 'TRANSIT', reason: '', primaryFocus: null } } as TripToday, 'UTC').sections[0]!.label).toBe('다음 일정');
    const can = todayAnswers(TODAY, 'UTC').find((one) => one.key === 'canDo')!.answer;
    expect(can).toMatch(/ · /); expect(can).not.toMatch(NO_ENGLISH);
    expect(can).toContain(tr('tripLive.thingsYouCouldDo', { count: 2 }));
  });

  it('head a day of the plan with its number and its date in one text', async () => {
    const { TimelineView, render, screen } = app();
    await render(<TimelineView buckets={[{ key: '2031-05-10', items: [MUSEUM] }]} tripStartDate="2031-05-09" tripId="t1" currentUserId="me" isOwner canEdit onItemPress={() => {}} onEditPress={() => {}} onItemsChanged={() => {}} showWarningsOnly={false} totalItemsCount={1} />);
    expect(screen.getByText(/^2일차 · 5월 10일$/)).toBeTruthy();
  });

  it('say how a layover ended and what others are open to in whole texts', () => {
    const { endedClause, describeIntentCounts, tr } = app();
    const said = ['COMPLETED', 'cancelled', 'EXPIRED', 'SOMETHING_NEW'].map((status) => tr('layover.endedNothingToCancel', { ended: endedClause(status) }));
    expect(new Set(said).size).toBe(4); for (const text of said) expect(text).not.toMatch(NO_ENGLISH);
    expect(describeIntentCounts({ food: 6, nightlife: 5, shopping: 4, culture: null, meetups: null })).toBe('음식 관심 6명 · 나이트라이프 관심 5명');
  });
});
