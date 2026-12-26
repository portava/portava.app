/**
 * CompassRemembers "Teach My Compass" interaction — isolated in its own file
 * so the changeText+press state commit lands on the file's first mounted
 * instance (RNTL React-19 renderer budget).
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { CompassRemembers } from '../CompassRemembers.tsx';

const noop = () => {};

describe('CompassRemembers — teach', () => {
  it('submits a trimmed teach statement', async () => {
    const onTeach = jest.fn();
    await render(
      <CompassRemembers memories={[]} onTeach={onTeach} onEdit={noop} onForget={noop} />,
    );
    const input = screen.getByLabelText('Preference to remember');
    expect(input).toBe(screen.getByTestId('teach-input'));
    expect(input.props.placeholder).toContain('I’m vegetarian'); // a quoted attribute shows "\\u2019" letter by letter
    await fireEvent.changeText(input, '  I love street food  ');
    expect(screen.getByLabelText('Preference to remember').props.value).toBe('  I love street food  ');
    await fireEvent.press(screen.getByRole('button', { name: 'Remember' }));
    expect(onTeach).toHaveBeenCalledWith('I love street food');
  });
});
