import { CommonActions, type NavigationState } from '@react-navigation/native';

/**
 * For `navigation.dispatch` once a login has ended: the sign-in page takes the place of every page. A page of `(auth)`
 * that is in front already stays (sign-in, or the word that a new password is set).
 *
 * The tabs go too. They would stay below the tabs of whoever signs in next: one more set after every sign-out, and
 * each goes on asking the server.
 *
 * All in one step. With a step in between, the page in front stood alone for a moment, and iOS made it the bottom page
 * although it may have come up over the others and is still shown that way.
 */
export function onlySignIn(state: NavigationState) {
  const front = state.routes[state.index]!;
  const signIn = { name: '(auth)', state: { routes: [{ name: 'sign-in' }] } } as NavigationState['routes'][number]; // the reset gives it its key
  return CommonActions.reset({ ...state, index: 0, routes: [front.name === '(auth)' ? front : signIn] });
}
