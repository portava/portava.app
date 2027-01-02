import { readFileSync } from "node:fs";

/**
 * Does this process still run? A stopped process whose parent is gone keeps its number until PID 1
 * collects it, and in some containers that takes seconds. kill(pid, 0) still finds it; it no longer runs.
 */
export function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
  let stat: string;
  // No /proc (macOS), or it went just now: the signal's answer stands, and callers ask again.
  try { stat = readFileSync(`/proc/${pid}/stat`, "utf8"); } catch { return true; }
  return !["Z", "X"].includes(stat.slice(stat.lastIndexOf(")") + 2)[0]!);
}
