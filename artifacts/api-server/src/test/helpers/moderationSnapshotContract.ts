/**
 * The moderation subject-snapshot CONTRACT shared with the mobile admin screen.
 *
 * `loadModerationSubjectSnapshots` decides the keys a moderator's client reads
 * (`excerpt` for post/comment/message/review, `displayName` for a buddy
 * listing, …). The mobile "User Reports" screen once read keys the server never
 * sent and its test passed on a hand-written fixture (verifier finding 1,
 * 2026-10-06). So the fixture both sides use is BUILT by buildSnapshotContract()
 * from the server's own readers over these rows, and committed at
 * CONTRACT_FIXTURE_PATH. Nothing writes that file automatically:
 * adminModerationReportReview.test.ts fails unless its bytes equal
 * contractFileText(buildSnapshotContract()), so after a reader changes, write
 * that string to the file by hand and re-run the mobile test, which renders
 * every entry. The same suite fails if a subject type in READERS has no `ok`
 * entry here, so a new reader cannot slip past the screen (VL5b N2).
 */
import { loadModerationSubjectSnapshots, type SubjectSnapshot } from "../../lib/moderationReportSnapshots.js";

export const CONTRACT_FIXTURE_PATH = "travel-buddy-standalone/app/admin/__tests__/fixtures/moderationSubjectSnapshots.json";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** One row per reader, with the text a moderator must be able to see. */
const ROWS: Record<string, Record<string, unknown>[]> = {
  profiles: [{ id: ID(1), name: "Nadia Rahman", handle: "nadia", account_status: "active" }],
  posts: [
    { id: ID(2), author_id: ID(1), content: "the reported post text", created_at: "2026-10-05T10:00:00.000Z", deleted_at: null },
    { id: ID(3), author_id: ID(1), content: "removed before review", created_at: "2026-10-05T10:00:00.000Z", deleted_at: "2026-10-05T11:00:00.000Z" },
  ],
  posts_comments: [{ id: ID(4), post_id: ID(2), user_id: ID(1), body: "the reported comment text", created_at: "2026-10-05T10:00:00.000Z", deleted_at: null }],
  messages: [{ id: ID(5), thread_id: ID(9), sender_id: ID(1), body: "the reported message text", created_at: "2026-10-05T10:00:00.000Z", deleted_at: null }],
  events: [{ id: ID(6), host_id: ID(1), title: "Night market crawl", starts_at: "2026-10-07T18:00:00.000Z", city: "Da Nang", state: "published" }],
  reviews: [{ id: ID(7), reviewer_id: ID(1), entity_type: "buddy", entity_id: ID(8), rating: 1, body: "the reported review text", state: "published",
    photos: [`post-media/${ID(1)}/1790000000001.jpg`, `post-media/${ID(1)}/1790000000002.jpg`] }],
  rent_buddy_profiles: [{ id: ID(8), user_id: ID(1), display_name: "Nadia", tagline: "Local food guide", status: "active" }],
  media_assets: [{ id: ID(10), owner_user_id: ID(1), media_type: "photo", caption: "the reported caption", moderation_status: "approved" }],
  places: [{ id: ID(11), name: "Han Market", address: "119 Tran Phu, Da Nang" }],
  stories: [
    { id: ID(13), owner_id: ID(1), media_type: "photo", caption: "the reported story text", state: "expired", created_at: "2026-10-05T10:00:00.000Z" },
    { id: ID(14), owner_id: ID(1), media_type: "video", caption: null, state: "active", created_at: "2026-10-05T10:00:00.000Z" },
  ],
  highlights: [
    { id: ID(15), owner_id: ID(1), media_type: "image/jpeg", caption: "the reported highlight text", created_at: "2026-10-05T10:00:00.000Z", deleted_at: null },
    { id: ID(16), owner_id: ID(1), media_type: "application/vnd.portava.post-reference+json", caption: null, created_at: "2026-10-05T10:00:00.000Z", deleted_at: null },
  ],
  memories: [
    { id: ID(17), owner_id: ID(1), title: "Hoi An at night", caption: "the reported memory text", state: "published", created_at: "2026-10-05T10:00:00.000Z" },
    { id: ID(18), owner_id: ID(1), title: "gone", caption: "gone too", state: "removed", created_at: "2026-10-05T10:00:00.000Z" },
  ],
  shared_moments: [{ id: ID(19), owner_id: ID(1), title: "Lantern festival", description: "the reported moment text", status: "active", created_at: "2026-10-05T10:00:00.000Z" }],
};

/** subject_type → the subject id each fixture report names. */
const REPORTS: Array<{ key: string; subject_type: string; subject_id: string | null }> = [
  { key: "user", subject_type: "user", subject_id: ID(1) },
  { key: "post", subject_type: "post", subject_id: ID(2) },
  { key: "post_deleted", subject_type: "post", subject_id: ID(3) },
  { key: "comment", subject_type: "comment", subject_id: ID(4) },
  { key: "message", subject_type: "message", subject_id: ID(5) },
  { key: "event", subject_type: "event", subject_id: ID(6) },
  { key: "review", subject_type: "review", subject_id: ID(7) },
  { key: "buddy_listing", subject_type: "buddy_listing", subject_id: ID(8) },
  { key: "media", subject_type: "media", subject_id: ID(10) },
  { key: "place", subject_type: "place", subject_id: ID(11) },
  { key: "story", subject_type: "story", subject_id: ID(13) },
  { key: "story_without_words", subject_type: "story", subject_id: ID(14) },
  { key: "highlight", subject_type: "highlight", subject_id: ID(15) },
  { key: "highlight_of_a_post", subject_type: "highlight", subject_id: ID(16) },
  { key: "memory", subject_type: "memory", subject_id: ID(17) },
  { key: "memory_removed", subject_type: "memory", subject_id: ID(18) },
  { key: "shared_moment", subject_type: "shared_moment", subject_id: ID(19) },
  { key: "not_found", subject_type: "post", subject_id: ID(99) },
  { key: "unsupported", subject_type: "trip", subject_id: ID(12) },
];

function fakeClient(failing: ReadonlySet<string> = new Set()) {
  return {
    from(table: string) {
      return {
        select(columns: string) {
          const asked = columns.split(", ");
          return {
            async in(col: string, ids: string[]) {
              if (failing.has(table)) return { data: null, error: { message: `${table} unavailable`, code: "XX000" } };
              // Only what the reader asked for, as the database answers: a column it forgets is not in the contract either.
              const rows = (ROWS[table] ?? []).filter((r) => ids.includes(String(r[col])));
              return { data: rows.map((r) => Object.fromEntries(asked.map((c) => [c, r[c]]))), error: null };
            },
          };
        },
      };
    },
  };
}

export interface ContractEntry {
  subject_type: string;
  subject_snapshot: SubjectSnapshot;
}

/** What the server emits for every fixture report, keyed by fixture name; plus one `unavailable`. */
export async function buildSnapshotContract(): Promise<Record<string, ContractEntry>> {
  const reports = REPORTS.map((r, i) => ({ id: `r${i}`, subject_type: r.subject_type, subject_id: r.subject_id }));
  const { snapshots } = await loadModerationSubjectSnapshots(fakeClient(), reports);
  const out: Record<string, ContractEntry> = {};
  REPORTS.forEach((r, i) => { out[r.key] = { subject_type: r.subject_type, subject_snapshot: snapshots.get(`r${i}`)! }; });
  const failed = await loadModerationSubjectSnapshots(fakeClient(new Set(["messages"])), [{ id: "u", subject_type: "message", subject_id: ID(5) }]);
  out.unavailable = { subject_type: "message", subject_snapshot: failed.snapshots.get("u")! };
  return out;
}

/** The committed file's exact bytes for a contract. */
export function contractFileText(contract: Record<string, ContractEntry>): string {
  return JSON.stringify(contract, null, 2) + "\n";
}
