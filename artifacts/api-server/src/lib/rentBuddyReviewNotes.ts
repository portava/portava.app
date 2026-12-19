/**
 * The private note a person adds to their review ("Admin-only — never shared
 * with your Buddy"), for the administrators' Review moderation list. Reviews are
 * copied, never the note into a review: no other route reads this table.
 * An administrator who is the person reviewed is not shown the note about them,
 * and not whether there is one either: every review about them carries the same
 * mark, `about_you`.
 *
 * Answers null when the notes cannot be read, so that the list can fail instead
 * of showing a review as if it had no note.
 */
export async function readReviewNotes(sc: any, reviews: any[], adminId: string): Promise<any[] | null> {
  const ids = reviews.map((r) => r.id).filter(Boolean);
  if (ids.length === 0) return reviews;
  const { data, error } = await sc.from("rent_buddy_review_notes")
    .select("review_id, note, created_at").in("review_id", ids).order("created_at", { ascending: true });
  if (error || (data !== null && !Array.isArray(data))) return null;
  const notes = (data ?? []) as Array<{ review_id: string; note: string; created_at: string }>;
  return reviews.map((r) => {
    if (r.reviewee_id === adminId) return { ...r, private_notes: [], about_you: true };
    const mine = notes.filter((n) => n.review_id === r.id).map((n) => ({ note: n.note, created_at: n.created_at }));
    return { ...r, private_notes: mine };
  });
}
