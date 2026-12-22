import { assistance } from "../../services/roamOutings.ts";

const unverified = "This application could not be verified.";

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
  const places = result.party === 1 ? "1 place" : result.party + " places";
  if (OVER.has(result.current ?? "")) over?.(); switch (result.current) {
    case "approved": return "Approved for " + places + ".";
    case "checked_in": return "Checked in for " + places + ".";
    case "requested": return "Waiting for host approval for " + places + ".";
    case "filed": return "Backup application received for " + places + ".";
    case "reconfirm": return "The meeting changed. Review the outing to reconfirm.";
    case "ended": return "This outing has ended.";
    case "withdrawn": return "This application was withdrawn.";
    case "expired": return "This application expired.";
    case "waitlisted": return "On the waiting list for " + places + ".";
    case "held": return "Places are on hold. Review the outing to accept.";
    case "superseded":
    case "closed":
    case "revoked": return "This application is no longer current."; case "declined": return "The host did not select this application."; case "unavailable": return "These places are no longer available.";
    default: return unverified;
  }
}

const OVER: ReadonlySet<string> = new Set(["ended", "withdrawn", "expired", "superseded", "closed", "revoked", "declined", "unavailable"]);
