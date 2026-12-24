/** Asking for help and Safe Return (routes/circle.ts, routes/safeReturn.ts, services/safeReturn). They say exactly who was told and who was not. */
export const help = {
  // The answer to a request for help from a circle, one per outcome. The wording is provisional: the owner has not seen it.
  stored: "We're alerting your host. Only the host is notified, not the rest of your circle. Stay safe.",
  self: "You are the host here, so no host alert was sent. Open Safe Return or contact someone you trust directly.",
  no_host: "No host is linked here, so no host alert was sent. Open Safe Return or contact someone you trust directly.",
  nobody: "Your request for help is saved and your circle can see it, but we could not alert your host. Please contact them directly.",
  uncertain: "Your request for help is saved and your circle can see it, but we could not confirm whether your host was alerted. Please contact them directly.",
  unreachable: "Your request for help is saved and your circle can see it, but your host can't receive alerts right now. Please contact them directly.",
  // The same three for somebody whose request no circle sees
  nobodyAlone: "Your request for help is saved, but we could not alert your host. Please contact them directly.",
  uncertainAlone: "Your request for help is saved, but we could not confirm whether your host was alerted. Please contact them directly.",
  unreachableAlone: "Your request for help is saved, but your host can't receive alerts right now. Please contact them directly.",
  // Safe Return
  contactsNotSaved: "Your timer is saved. Monitoring has not started. We could not save your trusted contacts. They will not be alerted — please add them again.",
  alertsUncertain: "We could not confirm that everyone was alerted. Please contact someone directly if you can.",
  // What a trusted contact sees of the person who shares where they are
  aTraveler: "A traveler",
  areaUnavailable: "location temporarily unavailable",
  areaUnknown: "location unknown",
  // Why Safe Return is suggested. Several are joined into one sentence.
  nightlife_plan: "This is a nightlife plan",
  late_night_activity: "This activity starts late at night",
  solo_activity: "You're going solo",
  location_caution_flag: "This area has a travel advisory",
  location_caution_unknown: "We couldn't check this area's travel advisories",
  new_city: "You're exploring a new city",
} as const;
