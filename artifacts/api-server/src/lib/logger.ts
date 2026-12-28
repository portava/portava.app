import pino from "pino";

// Hide access links and account deletion subjects. Strip query and fragment data
// and preserve only the action name on recognized bearer-link routes.
// Operate on the diagnostic string only, never on the URL used for routing.
export function requestLogPath(url: string | undefined): string | undefined {
  const path = url?.split(/[?#]/, 1)[0].replace(/(\/admin\/deletion-requests\/+)[^/]+/i, "$1:user");
  if (!path) return path;
  const link = /\/(invite|invite-link|share-link|event-passport|passport\/+event)\/+/i.exec(path);
  if (!link) return path;
  const prefix = path.slice(0, link.index + link[0].length);
  const action = /\/(accept|preview)\/?$/i.exec(path.slice(prefix.length));
  return prefix + ":token" + (action?.[0] ?? "");
}

// A database error may repeat a rejected row in details, hints, cause, stack
// and message. Project it before Pino or pino-http can expand Error objects,
// invoke toJSON or infer the log message. Do not mutate the caller's error.
const systemCodes = new Set([
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ABORT_ERR",
  "ERR_CANCELED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
  "db_error", "invalid_payload", "not_found", "unauthenticated", "forbidden", "rate_limited",
  "server_not_configured", "feature_disabled", "conflict", "upstream_error", "degraded_unavailable",
]);
const errorTypes = new Set(["TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError",
  "PostgrestError", "DatabaseError", "AggregateError", "ValidationError", "ZodError", "ReferenceError"]);

function errorFields(input: unknown) {
  if (input == null) return input;
  try {
    const error = typeof input === "object" ? input as Record<string, unknown> : { code: input } as Record<string, unknown>;
    const code = typeof error.code === "string" && (systemCodes.has(error.code)
      || /^(?:[0-9]{2}[0-9A-Z]{3}|[A-Z][0-9][0-9A-Z]{3}|PGRST[0-9]{3})$/.test(error.code)) ? error.code : undefined;
    const type = typeof error.name === "string" && errorTypes.has(error.name) ? error.name : "Error";
    const status = error.status ?? error.statusCode;
    const constraint = typeof error.constraint === "string" ? error.constraint
      : typeof error.message === "string" ? /constraint "([a-z_][a-z0-9_]{0,62})"/i.exec(error.message)?.[1] : undefined;
    return {
      type, code,
      status: typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
      retryable: typeof error.retryable === "boolean" ? error.retryable : undefined,
      constraint: code?.startsWith("23") && constraint && /^[a-z_][a-z0-9_]{0,62}$/i.test(constraint) ? constraint : undefined,
    };
  } catch {
    return { type: "Error" };
  }
}

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  hooks: {
    logMethod(args, method) {
      const first = args[0];
      if (first instanceof Error) args[0] = { err: errorFields(first) };
      else if (first && typeof first === "object" && ("err" in first || "error" in first)) {
        args[0] = {
          ...first,
          ...("err" in first && { err: errorFields(first.err) }),
          ...("error" in first && { error: errorFields(first.error) }),
        };
      }
      method.apply(this, args);
    },
  },
  redact: [
    "req.headers.authorization", "req.headers['x-story-upload']", "req.headers['x-route-fare-producer']", "req.headers['x-portava-capture-token']", "req.body.captureToken",
    "req.headers.cookie", "req.headers['x-rab-device-key']", "req.body.code", "req.body.data.latitude", "req.body.data.longitude",
    "res.headers['set-cookie']",
    // Also strip detail fields on child bindings.
    "err.details", "error.details", "err.detail", "error.detail",
  ],
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
