import { z } from "zod";

const integer = z.number().int().safe();
const member = z.object({
  actor: z.string().min(1),
  party: integer.positive(),
  state: z.enum(["pending", "held", "reconfirm", "waitlisted", "approved", "checked_in", "expired", "withdrawn", "closed"]),
  checkpoint: integer.positive(),
  deadline: integer,
}).strict();

const snapshot = z.object({
  capacity: integer.positive(),
  starts: integer,
  ends: integer,
  requestUntil: integer,
  decisionUntil: integer,
  meetUntil: integer,
  open: z.boolean(),
  active: z.boolean(),
  started: z.boolean(),
  allowLate: z.boolean(),
  waitlistEnabled: z.boolean(),
  checkpoint: integer.positive(),
  hosts: z.array(z.string().min(1)),
  members: z.array(member),
}).strict().refine(p => p.starts < p.ends && p.requestUntil <= p.decisionUntil &&
  p.decisionUntil <= p.ends && p.meetUntil <= p.ends, "inconsistent occurrence times")
  .refine(p => new Set(p.members.map(m => m.actor)).size === p.members.length, "duplicate occurrence member");

const temporary = new Set(["held", "reconfirm", "waitlisted", "pending"]);
type Occurrence = z.infer<typeof snapshot>;

/** Server-side projection from one authorized occurrence snapshot. A read never allocates capacity. */
export function occurrenceJoinView(raw: unknown, actor: string, party: unknown, now: unknown) {
  const plan: Occurrence = snapshot.parse(raw);
  const own = plan.members.find(m => m.actor === actor);
  const hosts = new Set(plan.hosts);
  const time = typeof now === "number" && Number.isSafeInteger(now) ? now : null;
  const started = time !== null && plan.started && time >= plan.starts;
  const canJoin = plan.open && (!started || plan.allowLate);

  function status() {
    if (time === null) return "invalid_time";
    if (!plan.active || time >= plan.ends) return "ended";
    if (hosts.has(actor)) return "hosting";
    if (own?.state === "approved" || own?.state === "checked_in") return own.state;
    if (own && temporary.has(own.state) && time < own.deadline) return own.state;
    if (!canJoin || time >= Math.min(plan.requestUntil, plan.meetUntil)) return "joining_closed";
    if (typeof party !== "number" || !Number.isSafeInteger(party) || party < 1 || party > plan.capacity) return "party_unavailable";
    let available = plan.capacity;
    for (const m of plan.members) {
      if (hosts.has(m.actor)) continue;
      const reserved = m.state === "approved" || m.state === "checked_in" ||
        ((m.state === "held" || m.state === "reconfirm") && time < m.deadline);
      if (reserved) available -= m.party;
    }
    if (party <= available) return "request";
    return plan.waitlistEnabled ? "waitlist" : "full";
  }

  const current = status();
  let action: string | null = null;
  let deadline: number | null = null;
  if (current === "request" || current === "waitlist") action = current;
  if (own && time !== null && temporary.has(current)) {
    deadline = own.deadline;
    if (own.checkpoint !== plan.checkpoint) action = "accept_move";
    else if (current === "held" && canJoin && time < Math.min(plan.decisionUntil, plan.meetUntil)) action = "take_offer";
  }
  if (current === "approved" && time !== null && started && time < plan.meetUntil) action = "checkin";
  return { status: current, action, deadline, checkpoint: plan.checkpoint, admissions_paused: !plan.open };
}
