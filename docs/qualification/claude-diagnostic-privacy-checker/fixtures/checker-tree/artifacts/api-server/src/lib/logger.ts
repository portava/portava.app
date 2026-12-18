import pino from "pino";
export const logger = pino({ redact: [] });
export function requestLogPath(url: string): string { return url.split("?")[0]; }
