/**
 * A change that a Buddy makes to a package of their own.
 *
 * A package for more than four people is looked at first (POST /rent-a-buddy/me/packages/v2). So an approval that was given
 * for four or fewer does not cover more: raised above four, the package waits for a review again. An approved package that
 * was for more than four already has been looked at.
 */
const LARGEST_GROUP_WITHOUT_REVIEW = 4;

/**
 * For how many people, as the database will read it. It takes a text like "2_0" for 20, which is no number here and passes
 * every comparison with a limit. So only a number is a group size, as the app sends it. LARGEST_STORED is no rule about
 * groups: the column (integer) holds no more.
 */
const LARGEST_STORED = 2147483647;
export const isGroupSize = (size: unknown): size is number => Number.isInteger(size) && (size as number) >= 1 && (size as number) <= LARGEST_STORED;
export const NO_GROUP_SIZE = "maxGroup must be a whole number of at least 1.";
/** The same for a booking. */
export const NO_PARTY_SIZE = "groupSize must be a whole number of at least 1.";

/**
 * `write` changes the package of this Buddy to the patch and `more`. `data` is the package as it is stored then, and null
 * when there is no such package.
 */
export async function changePackage(patch: Record<string, unknown>, write: (more: { admin_review_status?: string }) => any): Promise<{ data: any; error: any }> {
  if (!(Number(patch.max_group) > LARGEST_GROUP_WITHOUT_REVIEW) || patch.admin_review_status) {
    return write({}).select().maybeSingle();
  }
  // Each write asks for the state that it is right for. The second round is for an approval that came between the two.
  for (let round = 0; round < 2; round += 1) {
    const grown = await write({ admin_review_status: "pending" }).eq("admin_review_status", "approved").lte("max_group", LARGEST_GROUP_WITHOUT_REVIEW).select().maybeSingle();
    if (grown.error || grown.data) return grown;
    const other = await write({}).or(`admin_review_status.neq.approved,max_group.gt.${LARGEST_GROUP_WITHOUT_REVIEW}`).select().maybeSingle();
    if (other.error || other.data) return other;
  }
  return { data: null, error: null };
}
