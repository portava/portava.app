/**
 * The hourly pass over recordings that were uploaded and never sent (services/telegraph/voiceUploadNotes.ts). OFF until
 * voice_upload_cleanup_enabled is switched on: then a pass is one read of the switch. Reported at
 * GET /healthz/schedulers as "voiceUploadSweep".
 */
import { getServiceClient } from "./supabase.js";
import { logger } from "./logger.js";
import { removeUnsentRecordings, type VoiceUploadPass } from "../services/telegraph/voiceUploadNotes.js";
import { apiShutdown } from "./apiShutdown.js";
const INTERVAL_MS = 60 * 60_000;
const STARTUP_DELAY_MS = 120_000;

/** `lastSuccessAt`: a pass that left nothing behind it could not read or remove. A pass that is switched off is one. */
const status = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, consecutiveFailures: 0, lastPass: null as VoiceUploadPass | null };
export function getVoiceUploadSweepStatus() { return { ...status }; }

/** Counts only: the health page is open to everybody. */
export function voiceUploadSweepDetail(): string | undefined {
  const pass = status.lastPass;
  if (pass?.state === "ran") return `last pass: removed ${pass.removed}, kept ${pass.kept}, failed ${pass.failed}`;
  return pass?.state === "off" ? "switched off" : undefined;
}

/** One pass and its status. Never throws. */
export async function runVoiceUploadSweepTick(opts: { client?: any; nowMs?: number } = {}): Promise<VoiceUploadPass> {
  const nowMs = opts.nowMs ?? Date.now(), sc = opts.client ?? getServiceClient();
  status.lastAttemptAt = new Date(nowMs).toISOString();
  let pass: VoiceUploadPass = { state: "unreadable" };
  try { if (sc) pass = await removeUnsentRecordings(sc, nowMs); } catch (err) { logger.warn({ err }, "voice upload sweep threw"); }
  status.lastPass = pass;
  if (pass.state === "unreadable" || (pass.state === "ran" && pass.failed > 0)) {
    status.consecutiveFailures += 1;
    logger.warn({ ...pass, consecutiveFailures: status.consecutiveFailures }, "voice upload sweep did not complete: what it could not read or remove is still there");
  } else {
    status.consecutiveFailures = 0;
    status.lastSuccessAt = status.lastAttemptAt;
    if (pass.state === "ran" && pass.removed > 0) logger.info({ ...pass }, "voice upload sweep removed recordings that were never sent");
  }
  return pass;
}

let timer: ReturnType<typeof setTimeout> | null = null, generation = 0; // a pass re-arms only the loop it belongs to
export function startVoiceUploadSweep(): void {
  if (timer !== null) return;
  const own = ++generation;
  timer = setTimeout(function tick() {
    apiShutdown.job(() => runVoiceUploadSweepTick().finally(() => {
      if (timer !== null && own === generation) { timer = setTimeout(tick, INTERVAL_MS); timer.unref?.(); }
    }));
  }, STARTUP_DELAY_MS);
  timer.unref?.();
}
export function stopVoiceUploadSweep(): void { generation += 1; if (timer !== null) clearTimeout(timer); timer = null; }
