/**
 * Whether a request that was refused with this status may have been carried out
 * all the same. A gateway or a server that broke off can answer after the write;
 * "we could not check" (degraded_unavailable) is said before it.
 */
export const mayHaveRun = (status: number, error: unknown): boolean =>
  status === 408 || (status >= 500 && error !== 'degraded_unavailable');
