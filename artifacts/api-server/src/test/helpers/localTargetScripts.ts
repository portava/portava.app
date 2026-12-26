/**
 * Every script behind src/lib/localTargetGuard.mjs. localTargetGuard.test.ts checks that no
 * other script imports the guard and that each of these imports it first, and
 * localTargetScripts.test.ts starts each of them. Not a test file.
 */
export interface LocalTargetScript {
  /** From the root of the repository. */
  file: string;
  /** Where a person tells it the address of the API: the first argument, a variable, or nowhere. */
  api: "argument" | "API_BASE" | "SMOKE_API_BASE" | null;
  /** Its first request to the database, and to the API if it can be told where that is. */
  asksDatabase: string;
  asksApi?: string;
  /** What the address of the API ends in. */
  apiPath?: string;
}

const API = "artifacts/api-server/";
const USERS = "/auth/v1/admin/users";

export const LOCAL_TARGET_SCRIPTS: readonly LocalTargetScript[] = [
  // Checks of a running server
  { file: `${API}src/scripts/verify-buddy-live.ts`, api: "argument", asksDatabase: `POST ${USERS}`, asksApi: "POST /api/api/rent-a-buddy/apply" },
  { file: `${API}src/scripts/verify-approval-and-reconcile.ts`, api: "argument", asksDatabase: `POST ${USERS}`, asksApi: "POST /api/api/rent-a-buddy/apply" },
  { file: `${API}src/scripts/verify-events-discovery.ts`, api: "API_BASE", apiPath: "/api", asksDatabase: `POST ${USERS}`, asksApi: "GET /api/events" },
  { file: `${API}src/scripts/verify-demo-profile.ts`, api: "API_BASE", apiPath: "/api", asksDatabase: "POST /auth/v1/admin/generate_link", asksApi: "GET /api/users/anrole/posts" },
  { file: `${API}src/scripts/verifyModerationFkE2E.ts`, api: null, asksDatabase: `POST ${USERS}` }, // runs the app inside itself
  { file: `${API}src/test/smoke-live.ts`, api: null, asksDatabase: `POST ${USERS}` }, // always asks localhost:8080
  { file: `${API}scripts/smoke-settings-saves.mjs`, api: "SMOKE_API_BASE", asksDatabase: `POST ${USERS}`, asksApi: "POST /api/me/deactivate" },
  // Makers of test and demo content
  { file: `${API}src/scripts/seed-demo-buddies.ts`, api: null, asksDatabase: `GET ${USERS}` },
  { file: `${API}src/scripts/seed-demo-city-events.ts`, api: null, asksDatabase: `GET ${USERS}` },
  { file: `${API}src/scripts/seed-demo-profile.ts`, api: null, asksDatabase: `GET ${USERS}` },
  { file: `${API}src/scripts/seed-demo-social.ts`, api: null, asksDatabase: `GET ${USERS}` },
  { file: `${API}src/scripts/seed-test-media.ts`, api: null, asksDatabase: `GET ${USERS}` },
  { file: "scripts/src/seed-test-profiles.ts", api: null, asksDatabase: `GET ${USERS}` },
];
