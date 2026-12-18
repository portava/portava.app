// Lab-only: build (or reuse) the pressed template so later fixture servers open fast.
import { openPressedLayoverDb } from '../src/test/db/pressedLayoverDb.ts';
const t = Date.now();
const db = await openPressedLayoverDb();
console.log(JSON.stringify({ report: db.report, seconds: (Date.now() - t) / 1000, databaseUrlHost: new URL(db.databaseUrl!).host }));
await db.close();
