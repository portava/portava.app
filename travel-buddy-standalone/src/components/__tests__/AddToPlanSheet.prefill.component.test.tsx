/** The plan form opened from a suggestion: it starts with that title, category and day, and saves them. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; this is all the form uses of it.
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({ createPlanItem: jest.fn(async (_trip: string, item: object) => ({ id: 'p1', ...item })) }));

import { createPlanItem } from '../../features/trips/planning/tripPlan.ts';
import { AddToPlanSheet } from '../AddToPlanSheet.tsx';

it('starts filled in and saves what it was opened with', async () => {
  const onAdded = jest.fn();
  await render(<AddToPlanSheet visible tripId="t1" onClose={() => {}} onAdded={onAdded}
    prefill={{ title: 'Night market walk', category: 'dining', day: '2040-06-01' }} />);
  expect(screen.getByDisplayValue('Night market walk')).toBeTruthy();
  await fireEvent.press(screen.getByText('Add to Trip Plan'));
  expect(createPlanItem).toHaveBeenCalledWith('t1', expect.objectContaining({ title: 'Night market walk', category: 'dining', dayDate: '2040-06-01' }));
  expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }));
});
