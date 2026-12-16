import pino from "pino";

// These path segments carry access links. Strip query and fragment data
// and preserve only the action name on recognized bearer-link routes.
// Operate on the diagnostic string only, never on the URL used for routing.
export function requestLogPath(url: string | undefined): string | undefined {
  const path = url?.split(/[?#]/, 1)[0];
  if (!path) return path;
  const link = /\/(invite|invite-link|share-link|event-passport)\/+/i.exec(path);
  if (!link) return path;
  const prefix = path.slice(0, link.index + link[0].length);
  const action = /\/(accept|preview)\/?$/i.exec(path.slice(prefix.length));
  return prefix + ":token" + (action?.[0] ?? "");
}

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: [
    "req.headers.authorization", "req.headers['x-story-upload']", "req.headers['x-route-fare-producer']", "req.headers['x-portava-capture-token']", "req.body.captureToken",
    "req.headers.cookie", "req.headers['x-rab-device-key']", "req.body.code", "req.body.data.latitude", "req.body.data.longitude",
    "res.headers['set-cookie']",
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
