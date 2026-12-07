import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { TourDraftAssistant } from '../TourDraftAssistant.tsx';
import { draftTourStops, readDraftLandmarks } from '../tourDraft.ts';

describe('host-guided tour drafts', () => {
  it('distributes the available time without inventing visit details or publishing stops', () => {
    const route = draftTourStops(['Arcade', 'Square', 'Garden'], 60, 1, { 1: 'Look for the tiled fountain.' });
    expect(route.between).toBe(9);
    expect(route.stops.map(stop => stop.minutes)).toEqual([13, 25, 13]);
    expect(route.stops.map(stop => stop.teaser)).toEqual(['', 'Look for the tiled fountain.', '']);
    expect(route.stops.every(stop => !stop.preview && !stop.details)).toBe(true);
    expect(draftTourStops(['Arcade', 'Square'], 0, null, {}).stops[0].minutes).toBeUndefined();
    expect(readDraftLandmarks('Arcade\n Square ', 1).error).toMatch(/1 more stop/);
  });

  it('lets the host review before explicitly adding stops', async () => {
    const apply = jest.fn();
    await render(<TourDraftAssistant durationMinutes={60} remainingStops={4} onApply={apply} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Draft from landmarks' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Build draft' }));
    expect(screen.getByText('Enter at least one landmark.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Landmarks in visiting order'), 'Old mill\nHarbor pier');
    await fireEvent.press(screen.getByRole('button', { name: 'Build draft' }));
    await fireEvent.press(screen.getByRole('button', { name: /^Harbor pier,/ }));
    await fireEvent.changeText(screen.getByLabelText('Highlight for Harbor pier'), 'Watch the ferry arrive.');
    expect(apply).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Add to itinerary' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0][1]).toMatchObject({ landmark: 'Harbor pier', teaser: 'Watch the ferry arrive.', preview: false });
  });
});
