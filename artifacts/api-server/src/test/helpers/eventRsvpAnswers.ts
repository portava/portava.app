/**
 * Every answer an RSVP can hold, read from the schema (event_rsvps.status, the enum event_rsvp_status). A fixture that
 * makes an answer up describes a row the database refuses, and a test on it passes while the real write fails.
 */
import { vocabulary } from "./enumAwareSupabase.js";

export const RSVP_ANSWERS: readonly string[] = [...(vocabulary().values.get("event_rsvps.status") ?? [])];
if (RSVP_ANSWERS.length === 0) throw new Error("event_rsvps.status has no declared answers: the tests over them would run on nothing");
