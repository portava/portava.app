/** What a group should do next (services/telegraph/coordinationStages.ts). {what}, {question}, {place} and {plan} are the members' own words. */
export const nextStep = {
  overdue: "Overdue: {what}",
  decide: "Decide: {question}",
  meetAt: "Meet at {place}",
  leaveFor: "Leave for {plan}",
  underWay: "{plan} is under way",
  headBack: "Head back and let people know you're home",
} as const;
