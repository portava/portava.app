/**
 * An age limit or a number of places that a host typed is stored as it was meant, or the host is told. It is never
 * stored as "no limit": then minors could join an event for adults.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import { setActiveLocale } from '../../i18n/core.ts';
import type { MeetupDetail } from '../../services/meetups.ts';
import { changedFields } from '../eventEditDiff.ts';
import { ageAndTrustProblem, capacityProblem, eventLimits, type TypedLimits } from '../eventLimits.ts';
import { ageProblem, changedParts, meetupEditForm, meetupPatch } from '../meetupEditForm.ts';

afterEach(() => setActiveLocale('en', null));
const typed = (fields: Partial<TypedLimits>): TypedLimits => ({ maxAttendees: '', ageMin: '', ageMax: '', trustScoreMin: '', ...fields });
const problem = (fields: Partial<TypedLimits>) => capacityProblem(typed(fields)) ?? ageAndTrustProblem(typed(fields));

describe('the limits of an event', () => {
  it('are what was typed: "18+" is 18, and 1.000 people are 1000 on every phone', () => {
    for (const phone of ['en-US', 'vi-VN', 'de-DE', 'ar-EG']) {
      setActiveLocale('en', null, phone);
      const fields = { maxAttendees: '1.000', ageMin: '18+', ageMax: '٣٥', trustScoreMin: '72,5+' };
      assert.equal(problem(fields), null, phone);
      assert.deepEqual(eventLimits(typed(fields)), { maxAttendees: 1000, ageMin: 18, ageMax: 35, trustScoreMin: 72.5 }, phone);
    }
    assert.equal(problem({}), null);
    assert.deepEqual(eventLimits(typed({})), { maxAttendees: undefined, ageMin: undefined, ageMax: undefined, trustScoreMin: undefined });
  });

  it('stay the stored ones while the host is only making them clearer, and change to what was typed', () => {
    const stored = eventLimits(typed({ ageMin: '21' }));
    assert.deepEqual(changedFields(eventLimits(typed({ ageMin: '21+' })), stored), {});
    assert.deepEqual(changedFields(eventLimits(typed({ ageMin: '18+' })), stored), { ageMin: 18 });
    assert.deepEqual(changedFields(eventLimits(typed({ ageMin: '' })), stored), { ageMin: null });
  });

  it('that cannot be read are named, in the language of the app', () => {
    assert.equal(problem({ maxAttendees: '20 pp' }), 'Max attendees: enter a number such as 20.');
    assert.equal(problem({ ageMax: '35+' }), 'Max age: enter a number such as 20.');
    for (const ageMin of ['18-35', 'adults', '18.5', '-18']) assert.equal(problem({ ageMin }), 'Min age: enter a number such as 20.', ageMin);
    assert.equal(problem({ trustScoreMin: 'high' }), 'Minimum trust score: enter a number such as 12.50.');
    setActiveLocale('vi', vi, 'vi-VN');
    assert.equal(problem({ ageMin: 'x' }), 'Tuổi tối thiểu: hãy nhập một số, ví dụ 20.');
    setActiveLocale('ar', ar, 'ar-EG');
    assert.equal(problem({ ageMin: 'x' })?.replace(/[\u200e\u200f\u2066-\u2069]/g, ''), 'أدنى عمر: يُرجى إدخال رقم، مثل 20.');
  });
});

describe('the ages of a meetup', () => {
  const meetup = { title: 'Dinner', startsAt: null, approximateDate: null, ageLimitEnabled: true, minAge: 21, maxAge: 35 } as unknown as MeetupDetail;
  const edited = (fields: Partial<ReturnType<typeof meetupEditForm>>) => {
    const opened = meetupEditForm(meetup), form = { ...opened, ...fields };
    return { problem: ageProblem(form), patch: meetupPatch(form, changedParts(opened, form)) };
  };

  it('are read, or the person is told', () => {
    assert.deepEqual(edited({ minAge: '18+' }), { problem: null, patch: { ageLimitEnabled: true, minAge: 18, maxAge: 35 } });
    assert.deepEqual(edited({ minAge: '21 +' }), { problem: null, patch: {} });
    assert.equal(edited({ minAge: '18 or so' }).problem, 'Min age: enter a number such as 20.');
    assert.equal(edited({ maxAge: '35y' }).problem, 'Max age: enter a number such as 20.');
    assert.equal(edited({ ageLimitEnabled: false, minAge: 'x' }).problem, null);
  });
});
