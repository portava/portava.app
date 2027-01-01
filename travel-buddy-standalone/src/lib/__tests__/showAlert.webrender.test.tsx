/** showAlert with the real react-native-web, whose own Alert.alert does nothing. */
import { Alert, Platform } from 'react-native';
import { showAlert } from '../showAlert.ts';

const says = jest.fn();
const asks = jest.fn();
beforeEach(() => { says.mockReset(); asks.mockReset(); Object.assign(window, { alert: says, confirm: asks }); });

const question = (keep: () => void, go: () => void) => [
  { text: 'Keep', style: 'cancel' as const, onPress: keep }, { text: 'Cancel meetup', onPress: go },
] as [any, any];

it('CONTROL: this is web, where Alert.alert shows nothing', () => {
  expect(Platform.OS).toBe('web');
  Alert.alert('There was a problem', 'Not today');
  expect(says).not.toHaveBeenCalled();
});

it('a notice is told once, and its only button is pressed', () => {
  const ok = jest.fn();
  showAlert('There was a problem', 'Not today');
  showAlert('Done');
  showAlert('Read this', undefined, [{ text: 'OK', onPress: ok }]);
  expect(says.mock.calls).toEqual([['There was a problem\nNot today'], ['Done'], ['Read this']]);
  expect(ok).toHaveBeenCalledTimes(1);
});

it.each([[true, 0, 1], [false, 1, 0]])('OK is the act and Cancel is the cancel button, in either order: %s', (answer, kept, went) => {
  const keep = jest.fn();
  const go = jest.fn();
  asks.mockReturnValue(answer);
  showAlert('Cancel meetup?', 'All see it.', question(keep, go));
  const [a, b] = question(keep, go);
  showAlert('Cancel meetup?', 'All see it.', [b, a]);
  const text = 'Cancel meetup?\nAll see it.\n\nOK: Cancel meetup\nCancel: Keep';
  expect(asks.mock.calls).toEqual([[text], [text]]);
  expect([keep.mock.calls.length, go.mock.calls.length]).toEqual([2 * kept, 2 * went]);
});
