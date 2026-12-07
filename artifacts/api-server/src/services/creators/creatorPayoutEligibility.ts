// Owner decision 18. This read describes admission to the invite-only pilot and
// the checks required before payment. Nothing in it issues an invite or a payout.
import { readCurrentIdentityVerification } from "../identityVerification/currentVerification.js";

type CheckState = "met" | "not_met" | "unknown";
const check = (id: string, label: string, state: CheckState) => ({ id, label, state });
const stateOf = (value: boolean | null): CheckState => value === null ? "unknown" : value ? "met" : "not_met";

type Invitation = "active" | "expired" | "withdrawn" | "unknown";
interface PilotFacts {
  // Older databases predate the invitation register.
  invitation?: Invitation;
  accountMature: boolean | null;
  goodStanding: boolean | null;
  verifiedMinor: boolean | null;
  approvedTrail: boolean;
  acceptedContributions: number;
  reviewHold: boolean;
  pilotReviews?: "cleared" | "held" | "unknown";
}

function validFacts(value: unknown): value is PilotFacts {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<PilotFacts>;
  return (v.invitation === undefined || v.invitation === "unknown" || v.invitation === "active"
      || v.invitation === "expired" || v.invitation === "withdrawn")
    && (v.pilotReviews === undefined || v.pilotReviews === "unknown" || v.pilotReviews === "cleared" || v.pilotReviews === "held")
    && [v.accountMature, v.goodStanding, v.verifiedMinor].every(x => x === null || typeof x === "boolean")
    && typeof v.approvedTrail === "boolean" && typeof v.reviewHold === "boolean"
    && typeof v.acceptedContributions === "number" && Number.isInteger(v.acceptedContributions)
    && v.acceptedContributions >= 0 && v.acceptedContributions <= 3;
}

export async function readCreatorPayoutEligibility(sc: any, creatorId: string) {
  const [facts, identity] = await Promise.all([
    sc.rpc("creator_pilot_checklist_facts", { p_creator: creatorId }),
    readCurrentIdentityVerification(sc, creatorId),
  ]);
  if (facts?.error || !validFacts(facts?.data) || identity.state === "unreadable") return null;
  const f = facts.data;
  const adult: CheckState = f.verifiedMinor === true ? "not_met" : identity.state === "verified" && identity.providerMode === "live" && identity.adult ? "met" : "unknown";
  const contributions = f.approvedTrail || f.acceptedContributions >= 3;
  // A missing attempt, a self-reported birthday, a Buddy payout account, and a
  // test identity are not affirmative verification for a creator payment.
  const invitation = f.invitation ?? "unknown";
  const invitationEnded = invitation === "withdrawn" || invitation === "expired";
  const reviewsHeld = f.reviewHold || f.pilotReviews === "held";
  const reviews: CheckState = reviewsHeld ? "not_met" : invitation === "active" && f.pilotReviews === "cleared" ? "met" : "unknown";
  const checklist = [
    check("invitation", "Creator pilot invitation", invitation === "active" ? "met" : invitationEnded ? "not_met" : "unknown"),
    check("adult", "Age 18 or older", adult),
    check("account_age", "Account open for 30 days", stateOf(f.accountMature)),
    check("country", "Supported payout country", "unknown"),
    check("contributions", "One approved Trail or three accepted contributions", contributions ? "met" : "unknown"),
    check("standing", "Account in good standing", stateOf(f.goodStanding)),
    check("reviews", "Fraud and compliance reviews cleared", reviews),
    check("identity", "Identity verified before payment", identity.state === "verified" && identity.providerMode === "live" ? "met" : "unknown"),
    check("tax", "Tax details verified before payment", "unknown"),
    check("payout", "Payout destination verified before payment", "unknown"),
  ];
  const held = checklist.some(item => item.state === "not_met");
  const steps: string[] = [];
  if (f.accountMature === false) steps.push("Check again when your account has been open for 30 days.");
  if (adult !== "met" || identity.state !== "verified") steps.push("Review your identity verification to confirm your age and identity.");
  if (!contributions) steps.push("Submit a Trail for approval or contribute to Trails and Hidden Gems. An appeal can request review of older contributions.");
  if (invitation === "unknown") steps.push("Wait for a creator pilot invitation.");
  if (invitationEnded) steps.push("You can appeal if your creator pilot invitation status looks wrong.");
  if (reviewsHeld) steps.push("Appeal this assessment if you believe the review hold is incorrect.");
  else if (invitation === "active" && reviews === "unknown") steps.push("Wait for both creator pilot reviews to be confirmed.");
  steps.push("Wait for confirmation of your payout country and payment checks.");
  return {
    status: held ? "on_hold" : "awaiting_confirmation", eligible: held ? false : null, payable: false as const,
    reason: reviewsHeld || f.goodStanding === false ? "Account review required."
      : invitation === "expired" ? "Your creator pilot invitation has expired."
      : invitation === "withdrawn" ? "Your creator pilot invitation was withdrawn."
      : held ? "An entry requirement has not been met." : "Pilot eligibility is awaiting confirmation.",
    checklist, nextSteps: steps,
    appeal: { pathname: "/appeals", targetType: "creator_payout_eligibility", targetId: creatorId },
  };
}
