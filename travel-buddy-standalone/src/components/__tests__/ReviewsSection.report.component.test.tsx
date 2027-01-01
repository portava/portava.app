/** Somebody else's review can be reported with a button that has a name. A long press alone is out of reach of a screen reader. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ReviewsSection } from '../ReviewsSection.tsx';

// NOTE: intentional stub — only the focus of the page matters here.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (cb: () => (() => void) | void) => { require('react').useEffect(() => cb(), []); },
}));
let mockUserId: string | null = 'me';
jest.mock('../../context/SessionContext', () => ({
  ...jest.requireActual('../../context/SessionContext'),
  useSession: () => ({ isAuthed: !!mockUserId, userId: mockUserId }),
}));
const mockReviews = jest.fn();
jest.mock('../../services/reviews', () => ({
  ...jest.requireActual('../../services/reviews'),
  getTripReviews: (...args: unknown[]) => mockReviews(...args),
  getMyReview: jest.fn().mockResolvedValue({ exists: false }),
}));
// NOTE: intentional stub — what is reported is under test, not the sheet.
jest.mock('../ReportSheet.tsx', () => ({
  ReportSheet: ({ subjectId, subjectUserId }: { subjectId: string; subjectUserId?: string }) => {
    const { Text } = require('react-native');
    return <Text>{`report:${subjectId}:${subjectUserId}`}</Text>;
  },
}));

const review = (id: string, userId: string, displayName: string) => ({
  id, rating: 4, body: `Words of ${displayName}`, tags: [], anonymous: false, createdAt: '2026-01-01T00:00:00Z', state: 'published',
  reviewer: { id: userId, handle: displayName.toLowerCase(), displayName, avatarUrl: null },
});
beforeEach(() => {
  mockUserId = 'me';
  mockReviews.mockResolvedValue({ reviews: [review('r1', 'other', 'Alice'), review('r2', 'me', 'Bea')], total: 2, avgRating: 4, page: 1 });
});
const show = () => render(<ReviewsSection entityType="trip" entityId="t1" entityName="Test trip" canReview />);

it('reports the review of somebody else, and does not offer it on one\'s own', async () => {
  await show();
  await screen.findByText('Words of Alice');
  expect(screen.getAllByRole('button', { name: /^Report the review/ })).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Report the review by Alice' }));
  expect(screen.getByText('report:r1:other')).toBeTruthy();
});

it('is not offered to somebody who is signed out', async () => {
  mockUserId = null;
  await show();
  await screen.findByText('Words of Alice');
  expect(screen.queryByRole('button', { name: /^Report the review/ })).toBeNull();
});
