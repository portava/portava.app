import { CommonActions, type NavigationState } from '@react-navigation/native';

/**
 * For `navigation.dispatch`: every page below the one in front goes.
 *
 * After a sign-out only the front page is replaced by the sign-in page. The tabs of the person who left would stay
 * below it, and then below the tabs of whoever signs in next: one more set after every sign-out, and each goes on
 * asking the server.
 */
export function onlyFrontPage(state: NavigationState) {
  return CommonActions.reset({ ...state, index: 0, routes: state.routes.slice(state.index, state.index + 1) });
}
