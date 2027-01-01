/** Splits a line for a TiltHeading: everything but its last word holds still, the last word hangs. A single word hangs alone. */
export function hangLast(line: string): { lead: string; accent: string } {
  const words = line.trim().split(/\s+/);
  return { lead: words.slice(0, -1).join(' '), accent: words[words.length - 1] ?? '' };
}
