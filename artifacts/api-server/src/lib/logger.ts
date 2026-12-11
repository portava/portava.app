import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: [
    "req.headers.authorization", "req.headers['x-route-fare-producer']", "req.headers['x-portava-capture-token']", "req.body.captureToken",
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
