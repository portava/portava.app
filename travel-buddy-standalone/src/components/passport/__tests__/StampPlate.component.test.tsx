/** The small line on a struck stamp: whole, or not at all. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { StampPlate } from '../StampPlate.tsx';

it('prints the line under the name only where it fits, and always the name', async () => {
  const plate = (size: number) => <StampPlate label="Hidden Gem Finder" sublabel="Portugal · 2026" size={size} place={false} />;
  const view = await render(plate(132));
  expect(screen.getByText('Portugal · 2026')).toBeTruthy();
  await view.rerender(plate(92));
  expect(screen.queryByText(/Portugal/)).toBeNull();
  expect(screen.getByText('Hidden Gem Finder')).toBeTruthy();
});
