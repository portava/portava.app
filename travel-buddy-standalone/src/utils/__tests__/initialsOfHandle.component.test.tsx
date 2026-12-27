/** A person without a public name is written "@handle"; the picture then shows a letter, not the sign. */
import { initialsFor } from '../../components/ui/Avatar.tsx';
import { travelerInitials } from '../../components/discovery/TravelerMapLayer.tsx';
import { fallbackInitials } from '../identity.ts';

it.each([['@maya', 'M'], ['maya', 'M'], ['Maya Chen', 'MC'], ['@', '?'], ['', '?'], [null, '?']])('Avatar: %s', (name, letters) => {
  expect(initialsFor(name)).toBe(letters);
});

it('the map and the profile picture', () => {
  expect([travelerInitials('@maya'), travelerInitials('Maya Chen'), travelerInitials('@')]).toEqual(['MA', 'MC', '?']);
  expect([fallbackInitials({ displayName: '@maya' }), fallbackInitials({ handle: 'maya' }), fallbackInitials({ handle: '@' })]).toEqual(['MA', 'MA', '?']);
});
