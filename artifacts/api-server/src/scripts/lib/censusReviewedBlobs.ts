/**
 * A reviewed path must still name its reviewed Git blob in the index AND
 * have no unstaged change. Checking only the checkout misses staged changes
 * reverted on disk. Checking only the index misses edits before git add.
 */
export function changedReviews(
  named: readonly string[],
  reviewed: Record<string, string>,
  git: (args: string[]) => string,
): string[] {
  const paths = Object.keys(reviewed);
  if (!paths.length) return ["empty reviewedBlobs"];
  const allowed = new Set(named);
  const invalid = paths.filter(p => !allowed.has(p) || !/^[0-9a-f]{40}$/.test(reviewed[p] ?? ""));
  if (invalid.length) return invalid;

  // Literal, NUL-separated pathnames keep brackets in route files intact.
  const staged = new Map<string, string>();
  for (const entry of git(["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...paths]).split("\0")) {
    const match = /^100(?:644|755) ([0-9a-f]{40}) 0\t(.+)$/s.exec(entry);
    if (match) staged.set(match[2]!, match[1]!);
  }
  const dirty = new Set(git(["--literal-pathspecs", "diff", "--name-only", "-z", "--", ...paths]).split("\0"));
  return paths.filter(p => staged.get(p) !== reviewed[p] || dirty.has(p));
}
