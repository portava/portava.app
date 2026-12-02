import { scopedSchemaQuery } from "../../lib/capability/scopedSchemaQuery.js";
import { readFlagState } from "../../lib/capability/schemaCapability.js";
import { readContributorPayees } from "../../lib/intelConsent.js";

/** Complete the post-visit recognition for a persisted agreement. The caller
 * can safely retry after either the confirmation or reward acknowledgement is lost.
 * The API response never identifies whether another traveler's reward was earned. */
export async function recognizeConfirmedContribution(sc: any, claimId: string, visitorId: string): Promise<boolean> {
  const gate = await readFlagState(sc, "intel_rewards");
  if (gate !== "on") return gate !== "unreadable";
  const args = { p_claim: claimId, p_visitor: visitorId };
  const eligible = await scopedSchemaQuery<string>("localExpertRecognition", () => sc.rpc("local_expert_eligible_author", args));
  if (eligible.error) return false;
  if (eligible.data === null) return true;
  if (typeof eligible.data !== "string" || !eligible.data) return false;

  const payees = await readContributorPayees(sc, [eligible.data]);
  if (!payees.ok) return false;
  const author = payees.accountFor.get(eligible.data);
  if (!author) {
    // A truncated PostgREST page is insufficient to conclude that a consenting
    // author cannot be found. The ordinary receipt can be retried later.
    const { error, count } = await sc.from("intel_contribution_consent")
      .select("user_id", { head: true, count: "exact" }).eq("enabled", true).is("withdrawn_at", null);
    return !error && typeof count === "number" && count === payees.consentingAccounts;
  }
  if (author === visitorId) return true;

  const recorded = await scopedSchemaQuery<boolean>("localExpertRecognition", () =>
    sc.rpc("record_local_expert_recognition", { ...args, p_author: author }));
  // false is a completed recheck: consent or visibility may have changed.
  return !recorded.error && typeof recorded.data === "boolean";
}
