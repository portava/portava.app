/** The summary the owner of a memory is offered (services/memory/memoryNarrative.ts), what they agree to before an AI drafts one, and the chapters of the memory graph. The English is built there; services/memory/memoryTexts.ts says the same in the reader's language. */
export const memoryText = {
  // The summary, clause by clause. {date} is a day, a month or a year, as precisely as the memory knows it
  title: "“{title}”",
  fromDate: "A Memory from {date}",
  inPlace: "A Memory in {place}",
  place: "in {place}",
  photos: { one: "{count} photo", other: "{count} photos" },
  andPeople: { one: "with {count} person", other: "with {count} people" },
  people: { one: "With {count} person", other: "With {count} people" },
  caption: "You wrote: “{caption}”",
  nothing: "This Memory has no details to summarize yet.",
  // What a person agrees to before anything is sent (MEMORY_NARRATIVE_AI_DISCLOSURE_TEXT). A new wording needs a new version there
  aiDisclosure: "Optional AI summaries. When you ask for one, Portava sends a few facts about that one Memory to an AI service (OpenAI, through our hosting provider's AI integration) to draft a short summary: your title and caption exactly as you wrote them, the date, the city and country as stored with the Memory (less, or none, if you set its location to show less), and how many photos and tagged people it has. Map coordinates, the names of people you tagged, photo captions and anything someone else wrote are never sent. Memories you set to not resurface, to keep private forever, or to not personalize are never sent. The draft is checked against those facts, shown only to you, and not saved by Portava unless you choose to use it. You can turn this off at any time.",
  // Why the memory is not sent: the names of the settings the owner chose, then the sentence
  control_DO_NOT_RESURFACE: "“Do not bring this up again”",
  control_DO_NOT_INCLUDE_IN_RECAPS: "“Don't include in recaps”",
  control_KEEP_PRIVATE_FOREVER: "“Keep private forever”",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "“Don't use for personalization”",
  notSent: "This Memory is set to {names}, so it is not sent to the AI. You can change that in the Memory's settings.",
  // Chapters of the memory graph. The app writes its own titles; {id} is the id of a place or a person
  returningTo: "Returning to {id}",
  travellingWith: "Travelling with {id}",
} as const;
