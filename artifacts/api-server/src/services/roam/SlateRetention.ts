import { getServiceClient } from "../../lib/supabase.js";
import { logger } from "../../lib/logger.js";
import { apiShutdown } from "../../lib/apiShutdown.js";
// Drain full batches promptly, and poll once a minute when caught up. The
// database locks each batch so multiple API instances can share the sweep.
export function startRoamSlateRetention() {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function sweep() {
    let delay = 60_000;
    try {
      const client = getServiceClient();
      if (client) {
        const { data, error } = await client
          .rpc("roam_purge_expired_slates")
          .abortSignal(AbortSignal.timeout(5000));
        if (error) throw error;
        if (data === 512) delay = 1000;
      }
    } catch (err) {
      logger.warn({ err }, "Roam snapshot cleanup will retry");
    } finally {
      if (!stopped) {
        timer = setTimeout(() => apiShutdown.job(sweep), delay);
        timer.unref();
      }
    }
  }
  apiShutdown.job(sweep);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
