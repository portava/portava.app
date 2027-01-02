/**
 * The two sources the server writes for a hidden gem in a trip's plan. The second
 * one is the submitter's own entry for a gem that another member already has in
 * the plan: it lets the trip see the exact place.
 */
export const isGemPlanSource = (sourceType: string): boolean =>
  sourceType === 'hidden_gem' || sourceType === 'hidden_gem_by_submitter';
