import { writeSync } from "node:fs";
import type { Server, ServerResponse } from "node:http";
import type { RequestHandler } from "express";

export function apiShutdownTimeout(raw: string | undefined): number {
  const ms = Number(raw);
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 300_000 ? ms : 25_000;
}

/**
 * One controller per serving process. Importing the app for tests or another
 * executable installs no signal handlers. Only the owner of the listener binds it.
 *
 * Keep serving the live probe during a drain. Readiness and all other traffic
 * (including HTTP keep-alive requests on existing sockets) see the admission
 * decision before any body parser, webhook or route can start work.
 */
class ApiShutdown {
  private server?: Server;
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private get draining() { return this.signal.aborted; }
  private closing = false;
  private readonly streams = new Set<ServerResponse>();
  private jobError = (_error: unknown) => console.error('{"event":"scheduled_job_failed"}');
  private requests = 0;
  private jobs = 0;
  private effects = 0;

  readonly stopping = () => this.draining;

  readonly admit: RequestHandler = (req, res, next) => {
    if (this.draining) res.set("Connection", "close");
    if (req.method === "GET" || req.method === "HEAD") {
      if (req.path === "/api/healthz") return next();
      if (req.path === "/api/healthz/ready") {
        res.set("Cache-Control", "no-store").status(this.draining ? 503 : 200)
          .json({ ready: !this.draining });
        return;
      }
    }
    if (this.draining) {
      res.set("Cache-Control", "no-store").status(503).json({ error: "server_draining" });
      return;
    }
    this.requests++;
    const settled = () => {
      res.off("close", disconnected);
      res.off("finish", settled);
      this.requests--;
      this.closeIfIdle();
    };
    const disconnected = () => {
      if (res.writableEnded || !req.complete || req.method === "GET" || req.method === "HEAD") {
        settled();
        return;
      }
      // A peer closing a completed POST does not cancel its handler or SQL.
      // A destroyed socket will never emit 'finish'. Wait for the handler's
      // end() instead. An unconfirmed write must count against the deadline.
      res.off("finish", settled);
      const end = res.end.bind(res);
      res.end = ((...args: Parameters<typeof end>) => {
        res.end = end;
        try { return end(...args); } finally { settled(); }
      }) as typeof end;
    };
    res.once("finish", settled);
    res.once("close", disconnected);
    next();
  };

  /** Close subscription streams normally so clients reconnect. A finite
   * streaming response to an already admitted write still gets its grace. */
  subscription(res: ServerResponse): void {
    if (res.destroyed || res.writableEnded) return;
    if (this.draining) { res.end(); return; } // e.g. auth completed after SIGTERM
    this.streams.add(res);
    const remove = () => this.streams.delete(res);
    res.once("close", remove);
    res.once("finish", remove);
  }

  /** Wake sleeping workers without cancelling an operation already in flight. */
  async pause(ms: number): Promise<void> {
    if (this.draining) return;
    const signal = this.signal;
    await new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      signal.addEventListener("abort", wake, { once: true });
    });
  }

  startJobs(start: () => void): void {
    if (!this.draining) start();
  }

  /** Every scheduled pass, including delayed first ticks, enters here. */
  job(run: () => Promise<unknown>): void {
    if (this.draining) return;
    this.jobs++;
    // Calling run inside the try also catches a synchronous setup failure.
    // Keep each worker's own error handling and report otherwise lost failures.
    void (async () => {
      try { await run(); }
      catch (error) { this.jobError(error); }
      finally {
        this.jobs--;
        this.closeIfIdle();
      }
    })();
  }

  /** Already admitted work can still finish its required downstream writes. */
  track<T>(effect: Promise<T>): Promise<T> {
    this.effects++;
    return effect.finally(() => {
      this.effects--;
      this.closeIfIdle();
    });
  }

  bind(server: Server, jobError?: (error: unknown) => void): void {
    if (this.server) throw new Error("API listener already registered");
    this.server = server;
    if (jobError) this.jobError = jobError;
    // Keep the handlers installed. A repeated signal must never interrupt
    // a write or extend the original deadline.
    process.on("SIGTERM", this.stop);
    process.on("SIGINT", this.stop);
  }

  private readonly stop = (signal: NodeJS.Signals) => {
    if (this.draining) return;
    this.controller.abort();
    for (const res of this.streams) if (!res.destroyed && !res.writableEnded) res.end();
    const timeoutMs = apiShutdownTimeout(process.env.API_SHUTDOWN_TIMEOUT_MS);
    setTimeout(() => {
      // Do not rely on an async logger flushing after a forced exit.
      try {
        writeSync(2, JSON.stringify({
          event: "api_shutdown_timeout", signal, timeoutMs,
          activeRequests: this.requests, activeJobs: this.jobs, activeEffects: this.effects,
          closingListener: this.closing,
        }) + "\n");
      } finally {
        this.server?.closeAllConnections();
        process.exit(1);
      }
    }, timeoutMs);
    this.closeIfIdle();
  };

  private closeIfIdle(): void {
    if (!this.draining || this.closing || this.requests || this.jobs || this.effects) return;
    this.closing = true;
    // close() also waits for any last probe/refusal bytes to leave. Background
    // intervals and idle provider connections must not keep this process alive.
    this.server!.close((err) => process.exit(err ? 1 : 0));
  }
}

export const apiShutdown = new ApiShutdown();
