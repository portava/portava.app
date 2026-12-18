import { logger as rootLogger, requestLogPath } from "../lib/logger";
import { reportProblem, viaOptions } from "../lib/report";
const child = rootLogger.child({ route: "places" });
const { warn: complain } = rootLogger;
export function search(req: any, res: any) {
  const { q: typed, lat } = req.query;
  child.warn({ query: typed }, "renamed and destructured");
  complain({ lat }, "destructured method");
  req.log.info({ path: requestLogPath(req.url) }, "sanitized");
  req.log.info({ count: typed.length }, "aggregate only");
  const line = { email: req.body.email };
  req.log.error({ ...line }, "spread");
  reportProblem({ text: typed });
  viaOptions({ id: "1", log: req.log, note: req.body.note });
  mystery.log.warn({ note: typed }, "unresolved holder");
}
declare const mystery: any;
