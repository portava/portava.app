/** One plain sentence for a tap whose change did not happen: "Could not save this buddy". Never let it go back in silence. */
import { errorCopy } from './errorCopy.ts';
import { showAlert } from './showAlert.ts';

export function notDone(what: string, message?: unknown): void {
  showAlert(`Could not ${what}`, errorCopy(message, 'Please try again.'));
}
