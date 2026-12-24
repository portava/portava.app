/**
 * The plan of a trip in every language: the words change, what is sent does not. The same taps in English, Vietnamese
 * and Arabic have to send the same change, and in the other two nothing of the plan may be left in English.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
import type { TripPlanItem } from '../../../types/models.ts';

const mockUpdate = jest.fn(async (_trip: string, id: string, patch: Partial<TripPlanItem>) => ({ ...DINNER, id, ...patch }));
jest.mock('../../../features/trips/planning/tripPlan.ts', () => ({
  ...jest.requireActual('../../../features/trips/planning/tripPlan.ts'),
  updatePlanItem: (...sent: Parameters<typeof mockUpdate>) => mockUpdate(...sent),
}));
// NOTE: intentional stub. The place search reads the network and the phone's position, and is not on this screen.
jest.mock('../../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

const DINNER: TripPlanItem = {
  id: 'item-1', tripId: 'trip-1', creatorId: 'me', title: 'Bún chả Hương Liên', category: 'activity', status: 'tentative',
  sourceType: 'manual', sourceId: null, dayDate: '2031-05-10', startsAt: null, endsAt: null, locationName: null, notes: null, sortOrder: 1,
  visibility: 'members', lat: null, lng: null, locationIsPrivate: false, lockType: 'optional', warnings: ['time_overlap', 'duplicate', 'outside_trip_dates'],
  createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z',
};
const STAY: TripPlanItem = { ...DINNER, id: 'item-2', title: 'Sofitel', category: 'accommodation', status: 'confirmed', lockType: 'fixed', warnings: [] };

const WORDS = {
  en: { category: 'Category, Activity', dining: 'Dining', confirmed: 'Confirmed', fixed: 'Fixed', notes: 'Notes', save: 'Save changes', done: 'Mark as done', clash: '⚡ Conflict' },
  vi: { category: 'Danh mục, Hoạt động', dining: 'Ăn uống', confirmed: 'Đã xác nhận', fixed: 'Cố định', notes: 'Ghi chú', save: 'Lưu thay đổi', done: 'Đánh dấu đã xong', clash: '⚡ Trùng giờ' },
  ar: { category: 'الفئة، \u2068نشاط\u2069', dining: 'الطعام', confirmed: 'مؤكَّد', fixed: 'ثابت', notes: 'ملاحظات', save: 'حفظ التغييرات', done: 'تحديد كمنجز', clash: '⚡ تعارض' },
};

beforeEach(() => { mockUpdate.mockClear(); });

describe.each(['en', 'vi', 'ar'] as const)('the plan in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    ...require('../PlanItemSheet.tsx') as typeof import('../PlanItemSheet.tsx'),
    ...require('../TimelineView.tsx') as typeof import('../TimelineView.tsx'),
  }));

  it('sends the same change when an item is edited', async () => {
    const { PlanItemSheet, render, screen, fireEvent, act, englishOnScreen } = app();
    await render(
      <PlanItemSheet item={DINNER} tripId="trip-1" currentUserId="me" isOwner startInEditMode onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />,
    );
    await fireEvent.press(screen.getByLabelText(words.category));
    if (locale !== 'en') expect(englishOnScreen('itinerary')).toEqual([]); // with the list of categories open
    await fireEvent.press(screen.getByText(words.dining));
    await fireEvent.press(screen.getByText(words.confirmed));
    await fireEvent.press(screen.getByText(words.fixed));
    await fireEvent.changeText(screen.getByLabelText(words.notes), 'Bàn cạnh cửa sổ');
    await act(async () => { fireEvent.press(screen.getByLabelText(words.save)); });
    expect(mockUpdate.mock.calls).toEqual([['trip-1', 'item-1', { category: 'dining', status: 'confirmed', lockType: 'fixed', notes: 'Bàn cạnh cửa sổ' }]]);
  });

  it('shows the item and its day, and marks it done', async () => {
    const { PlanItemSheet, TimelineView, render, screen, fireEvent, act, englishOnScreen } = app();
    await render(<>
      <TimelineView
        buckets={[{ key: '2031-05-10', items: [DINNER, STAY] }, { key: '__unscheduled__', items: [] }]} tripStartDate="2031-05-09" tripId="trip-1" currentUserId="me"
        isOwner canEdit onItemPress={() => {}} onEditPress={() => {}} onItemsChanged={() => {}} showWarningsOnly totalItemsCount={5}
      />
      <PlanItemSheet item={DINNER} tripId="trip-1" currentUserId="me" isOwner onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} onSetupSafeReturn={() => {}} />
    </>);
    expect(screen.getByText(words.clash)).toBeTruthy();
    if (locale !== 'en') expect(englishOnScreen('itinerary')).toEqual([]);
    await fireEvent.press(screen.getAllByRole('button', { name: new RegExp(DINNER.title) }).at(-1)!); // its menu
    await act(async () => { fireEvent.press(screen.getAllByText(words.done)[0]!); }); // the open card below has such a button too
    expect(mockUpdate.mock.calls).toEqual([['trip-1', 'item-1', { status: 'done' }]]);
  });
});
