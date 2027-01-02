/**
 * Trips spec §17.3 — Trip Rescue, PURE (census-trips TR320–TR328).
 *
 *   "A rescue entry point routes to typed problems such as missed transport,
 *    hotel issue, lost crew, no ride, travel-document issue, stranded
 *    traveler, or emergency assistance. Compass can organize context but
 *    must escalate to airline, airport, embassy/consulate, local emergency,
 *    or human support where appropriate."
 *
 * A rescue PLAN is a function of the typed problem and what the trip knows:
 * the steps in order, who to escalate to and why (institutions by name, not
 * the user's own contacts — that is Safe Return's job), the disruption to
 * declare through the kernel (2785) so §17.2's switch flips, and what
 * Compass may and may not do about it. The route (POST /trips/:id/rescue)
 * declares the disruption and returns the plan; nothing here writes.
 */

export const RESCUE_PROBLEMS = ["missed_transport", "hotel_issue", "lost_crew", "no_ride", "travel_document", "stranded", "emergency"] as const;
export type RescueProblem = (typeof RESCUE_PROBLEMS)[number];

export const ESCALATION_TARGETS = ["airline", "airport", "rail_or_transit_operator", "property", "embassy_consulate", "local_emergency", "human_support", "trip_crew", "trusted_circle"] as const;
export type EscalationTarget = (typeof ESCALATION_TARGETS)[number];

export interface RescueContext {
  now: number;
  /** The destination's emergency number, when the trip knows its country. */
  emergencyNumber?: string | null;
  destinationCountry?: string | null;
  /** The traveller's home country, for the consulate. */
  homeCountry?: string | null;
  /** The next commitment that the problem threatens. */
  nextCommitment?: { id: string; type: string; arriveBy: string | null } | null;
  /** The lodging commitment or reservation in play. */
  lodging?: { id: string; title: string | null; confirmationRef: string | null } | null;
  /** The transport segment or reservation in play. */
  transport?: { id: string; mode: string; providerRef: string | null; fallbackId: string | null } | null;
  /** Crew members with a shared position right now (for lost_crew). */
  crewWithPosition?: string[];
  /** Safe Return is available to attach. */
  safeReturnAvailable?: boolean;
}

export interface RescueStep { order: number; action: string; who: "traveller" | "compass" | "crew"; detail: string }
export interface RescueEscalation { to: EscalationTarget; why: string; when: "now" | "if_unresolved" | "if_unsafe" }

export interface RescuePlan {
  problem: RescueProblem;
  severity: "minor" | "major" | "critical";
  /** The 2785 disruption to declare so §17.2's switch flips. */
  declare: { kind: "transport" | "lodging" | "safety" | "health" | "venue" | "other"; severity: "minor" | "major" | "critical"; note: string };
  steps: RescueStep[];
  escalation: RescueEscalation[];
  /** §17.3: what Compass may do (organise) and must not (act for an institution). */
  compass: { may: string[]; mustNot: string[] };
  safeReturn: "attach" | "offer" | "not_applicable";
  explanation: string[];
}

const PROBLEM_SEVERITY: Readonly<Record<RescueProblem, RescuePlan["severity"]>> = {
  missed_transport: "major", hotel_issue: "major", lost_crew: "major", no_ride: "minor", travel_document: "critical", stranded: "critical", emergency: "critical",
};
const PROBLEM_KIND: Readonly<Record<RescueProblem, RescuePlan["declare"]["kind"]>> = {
  missed_transport: "transport", hotel_issue: "lodging", lost_crew: "safety", no_ride: "transport", travel_document: "other", stranded: "safety", emergency: "safety",
};

/** What the crew reads about it on the trip. */
const DECLARED_AS: Readonly<Record<RescueProblem, string>> = {
  missed_transport: "Missed transport", hotel_issue: "Problem with the place to stay", lost_crew: "Somebody lost the crew", no_ride: "No way to get there",
  travel_document: "Travel document problem", stranded: "Somebody is stranded", emergency: "Emergency",
};

export function planRescue(problem: RescueProblem, ctx: RescueContext): RescuePlan {
  const steps: RescueStep[] = [];
  const escalation: RescueEscalation[] = [];
  const explanation: string[] = [];
  let n = 0;
  const step = (who: RescueStep["who"], action: string, detail: string) => steps.push({ order: ++n, who, action, detail });
  const may = ["gather the trip's context: the commitment, the reservation, the crew's state", "draft what to say to the institution, with the reference numbers", "propose a replan through the command path once the traveller is safe"];
  const mustNot = ["book, cancel or rebook on the traveller's behalf", "invent a flight, booking or place fact", "relax a safety constraint or expand a certified window"];
  let safeReturn: RescuePlan["safeReturn"] = "not_applicable";

  // Somebody in trouble reads these words as they stand, and Compass quotes them. So they are short, speak to the person,
  // and never say that something was done: a "compass" step is a place in the app where the person can do it.
  switch (problem) {
    case "missed_transport": {
      step("traveller", "Go to the operator's desk or open its app now", ctx.transport?.providerRef ? `Your reference is ${ctx.transport.providerRef}.` : "Your booking reference is with the reservation on this trip.");
      if (ctx.transport?.fallbackId) step("compass", "Look at the backup for this journey", "Your trip has a second way planned for it.");
      step("compass", "Replan the day", ctx.nextCommitment ? "Something with a fixed time comes next. A new plan for the day shows what has to move." : "A new plan for the day shows what has to move.");
      escalation.push({ to: ctx.transport?.mode === "flight" ? "airline" : "rail_or_transit_operator", why: "Only they can rebook a departure you missed.", when: "now" });
      if (ctx.transport?.mode === "flight") escalation.push({ to: "airport", why: "The transfer desk helps with missed connections.", when: "if_unresolved" });
      break;
    }
    case "hotel_issue": {
      step("traveller", "Speak to the desk where you are staying", ctx.lodging?.confirmationRef ? `Show them your confirmation, ${ctx.lodging.confirmationRef}.` : "Your confirmation is with the reservation on this trip.");
      step("compass", "Look for another place to sleep", "Your crew may have saved an idea for one on this trip.");
      escalation.push({ to: "property", why: "They have the room and set the rules.", when: "now" });
      escalation.push({ to: "human_support", why: "The booking site's support can change or refund a booking. Compass cannot.", when: "if_unresolved" });
      break;
    }
    case "lost_crew": {
      step("compass", "See who shares a location", ctx.crewWithPosition?.length ? `${ctx.crewWithPosition.length} of your crew ${ctx.crewWithPosition.length === 1 ? "shares" : "share"} a location now.` : "Look at where your crew are, and ask the others to share theirs.");
      step("crew", "Agree on a place to meet", "The trip can suggest one that is fair for everybody.");
      step("compass", "Ask the missing person to start Safe Return", "With it they can say that they are on the way, have arrived or need help.");
      safeReturn = ctx.safeReturnAvailable === false ? "not_applicable" : "offer";
      escalation.push({ to: "trip_crew", why: "They may know where everybody was last.", when: "now" });
      escalation.push({ to: "local_emergency", why: "If somebody cannot be reached and may be in danger, the police can help.", when: "if_unsafe" });
      break;
    }
    case "no_ride": {
      step("traveller", "Try another way", "Public transport, a short walk, or a ride with somebody from your crew.");
      step("compass", "Check for trouble with transport", "Trip pulse shows it when something is known.");
      step("compass", "Check how much time you have", "Your free time shows when you have to leave for the next fixed time.");
      escalation.push({ to: "rail_or_transit_operator", why: "The last train or bus may still run. They know.", when: "if_unresolved" });
      break;
    }
    case "travel_document": {
      step("traveller", "Contact your embassy or consulate", ctx.homeCountry ? `The one of ${ctx.homeCountry} in ${ctx.destinationCountry ?? "the country you are in"}.` : "The one of your home country in the country you are in.");
      step("traveller", "Gather what they will ask for", "Your passport details, your itinerary and your ticket home.");
      step("traveller", "Check your journey home", "Nothing is cancelled. You may need the new document before you can board.");
      escalation.push({ to: "embassy_consulate", why: "Only they can give you an emergency travel document.", when: "now" });
      escalation.push({ to: "airline", why: "They decide whether you can board with a replacement document.", when: "if_unresolved" });
      break;
    }
    case "stranded": {
      step("traveller", "Find shelter and a way back", "Where you are staying and your transport are on this trip.");
      step("crew", "Ask your crew", "Somebody with a ride or a room may be near.");
      step("compass", "Start Safe Return", "You set the time, and the people you choose hear about it if you do not check in.");
      safeReturn = "attach";
      escalation.push({ to: "trip_crew", why: "They know you and may be near.", when: "now" });
      escalation.push({ to: "local_emergency", why: "Call them if you are not safe where you are.", when: "if_unsafe" });
      escalation.push({ to: "human_support", why: "A person can do more than an app when you are stuck.", when: "if_unresolved" });
      break;
    }
    case "emergency": {
      step("traveller", "Call the local emergency number", ctx.emergencyNumber ? `It is ${ctx.emergencyNumber} in ${ctx.destinationCountry ?? "the country you are in"}.` : "Ask people near you if you do not know it.");
      step("traveller", "Tell your crew and the people you trust", "Do not rely on the app for it. Write to them or call them yourself.");
      safeReturn = "attach";
      escalation.push({ to: "local_emergency", why: "They send help.", when: "now" });
      escalation.push({ to: "trusted_circle", why: "People you trust can help from where they are.", when: "now" });
      escalation.push({ to: "embassy_consulate", why: "They help with medical or legal trouble in another country.", when: "if_unresolved" });
      break;
    }
  }
  const severity = PROBLEM_SEVERITY[problem];
  explanation.push(`${problem.replace(/_/g, " ")}: ${severity}; ${steps.length} step(s), ${escalation.length} escalation(s)`);
  explanation.push("Compass organises context; it escalates to the institution and does not act for it (§17.3)");
  return {
    problem, severity,
    declare: { kind: PROBLEM_KIND[problem], severity, note: DECLARED_AS[problem] },
    steps, escalation, compass: { may, mustNot }, safeReturn, explanation,
  };
}
