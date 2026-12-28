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
  return movedFrom(named, reviewed, git);
}

/**
 * A path that an entry names without a reviewed version. Nobody says that it was
 * read. The version it had is noted (`notedBlobs`), so that its NEXT change makes
 * the census stale instead of passing under the old name.
 * `lost` are paths that are in no commit any more: a name alone, nothing to watch.
 */
export function changedNames(
  named: readonly string[],
  reviewed: Record<string, string>,
  noted: Record<string, string>,
  git: (args: string[]) => string,
): string[] {
  const paths = named.filter(p => !Object.hasOwn(reviewed, p));
  if (!paths.length) return [];
  const watched = paths.filter(p => Object.hasOwn(noted, p));
  const unwatched = paths.filter(p => !Object.hasOwn(noted, p));
  const present = !unwatched.length ? [] :
    git(["--literal-pathspecs", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...unwatched]).split("\0").filter(Boolean);
  const pins = Object.fromEntries(watched.map(p => [p, noted[p]!]));
  return [...(watched.length ? movedFrom(watched, pins, git) : []), ...new Set(present)].sort();
}

function movedFrom(named: readonly string[], reviewed: Record<string, string>, git: (args: string[]) => string): string[] {
  const paths = Object.keys(reviewed);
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
