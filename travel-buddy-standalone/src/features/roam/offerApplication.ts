import { assistance } from "../../services/roamOutings.ts"; import { tr } from '../../i18n/index.ts';

const unverified = tr('gems.thisApplicationCouldNotVerified');

/** Checking a receipt must never send a filing. An earlier application
 * outcome is history. Only the current party can confirm admission. */
export async function offerApplication(
  action: "file" | "status",
  token: string,
  party?: number, over?: () => void, // called when the server says the application has ended
): Promise<string> {
  if (!token || (action === "file" && (!party || !Number.isSafeInteger(party) || party < 1))) return unverified;
  const result = await assistance<{ token?: string; party: number; outcome: string; current?: string }>({ action, token });
  if (!result || !Number.isSafeInteger(result.party) || result.party < 1 ||
      (party !== undefined && result.party !== party) ||
      ((action === "status" || result.token !== undefined) && result.token !== token) ||
      (result.outcome !== "requested" && result.outcome !== "filed")) return unverified;
  const places = { count: result.party };
  if (OVER.has(result.current ?? "")) over?.(); switch (result.current) {
    case "approved": return tr('gems.approvedFor', places);
    case "checked_in": return tr('gems.checkedInFor', places);
    case "requested": return tr('gems.waitingHostApproval', places);
    case "filed": return tr('gems.backupApplicationReceivedFor', places);
    case "reconfirm": return tr('gems.theMeetingChangedReviewOutingReconfirm');
    case "ended": return tr('gems.thisOutingHasEnded');
    case "withdrawn": return tr('gems.thisApplicationWasWithdrawn');
    case "expired": return tr('gems.thisApplicationExpired');
    case "waitlisted": return tr('gems.onWaitingList', places);
    case "held": return tr('gems.placesHoldReviewOutingAccept');
    case "superseded":
    case "closed":
    case "revoked": return tr('gems.thisApplicationNoLongerCurrent'); case "declined": return tr('gems.theHostDidNotSelectApplication'); case "unavailable": return tr('gems.thesePlacesNoLongerAvailable');
    default: return unverified;
  }
}

const OVER: ReadonlySet<string> = new Set(["ended", "withdrawn", "expired", "superseded", "closed", "revoked", "declined", "unavailable"]);
