/**
 * react-native-web drops accessibilityState and accessibilityValue, so a browser heard three audiences for one's profile
 * and not which of them was chosen. These helpers give it the aria words, and a phone nothing.
 */
import { Platform } from 'react-native';
import { webName, webState } from '../spokenOnWeb.ts';

afterEach(() => { jest.restoreAllMocks(); });

it('is nothing on a phone, where the native props speak', () => {
  expect(webState({ checked: true }, 'radio')).toBeUndefined();
  expect(webName('Start', '10:00 PM')).toBeUndefined();
});

describe('in a browser', () => {
  beforeEach(() => { jest.replaceProperty(Platform, 'OS', 'web'); });

  it('says which option is chosen, and that the others are not', () => {
    expect(webState({ checked: true }, 'radio')).toMatchObject({ 'aria-checked': true });
    expect(webState({ checked: false }, 'radio')).toMatchObject({ 'aria-checked': false });
    // An option that only says "selected" is still a checked one there.
    expect(webState({ selected: true }, 'checkbox')).toMatchObject({ 'aria-checked': true, 'aria-pressed': undefined });
  });

  it('says a tab is selected and a filter is pressed', () => {
    expect(webState({ selected: true }, 'tab')).toMatchObject({ 'aria-selected': true, 'aria-pressed': undefined });
    expect(webState({ selected: false })).toMatchObject({ 'aria-pressed': false, 'aria-selected': undefined });
  });

  it('says open and busy, and leaves busy out when nothing is under way', () => {
    expect(webState({ expanded: false, busy: true })).toMatchObject({ 'aria-expanded': false, 'aria-busy': true });
    expect(webState({ busy: false })).toMatchObject({ 'aria-busy': undefined });
    expect(webState(undefined)).toBeUndefined();
  });

  it('puts the facts after the name, and adds nothing where there are none', () => {
    expect(webName('Start', '10:00 PM')).toEqual({ 'aria-label': 'Start, 10:00 PM' });
    expect(webName('Close Friends', undefined)).toBeUndefined();
    expect(webName(undefined, 'Verified')).toBeUndefined();
  });
});
