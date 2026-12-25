/** For tests of the deletion around the rulings of the owner on single tables.
 *
 * Their stand-in for the database answers what the deletion itself asks and does. It knows
 * nothing of the approved steps, so the deletion would not start. Importing this file takes
 * the approvals away for the test file that does it, and for no other: each one runs in a
 * process of its own. What the approved steps do is tested in approvedRulings.test.ts,
 * approvedHolds.test.ts, and on a real database in db/accountTableRulingsService.db.test.ts. */
import { _setRulingsForTest, rulingsToday } from '../../services/accountDeletion/approvedRulings.js';

_setRulingsForTest({ ...rulingsToday(), approvals: [] });
