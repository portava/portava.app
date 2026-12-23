import { z } from "zod";
import { readRoamDraft, saveRoamDraft } from "../../services/roamRecovery.ts";
import { router } from "expo-router";
import { InterruptedRoamActions } from "../roam/InterruptedRoamActions.tsx";
import { HoldNotice, partyState } from "../roam/HoldNotice.tsx";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSession } from "../../context/SessionContext.tsx";
import { uuid } from "expo-modules-core";
import {
  actOnOuting,
  createOuting,
  listOutings,
  type DatedOuting,
  type OutingMember,
  type RoamOuting,
  type SeatCommand,
} from "../../services/roamOutings.ts";
import {
  color,
  radius,
  space,
  typography,
  type as typeStyle,
} from "../../theme/tokens.ts";

export function Button({
  label,
  run,
  disabled = false,
}: {
  label: string;
  run: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={run}
      style={s.button}
    >
      <Text style={s.link}>{label}</Text>
    </Pressable>
  );
}
/** The owner still decides admission. Recheck at tap time as a suspended
 * JavaScript timer may resume after the action's exclusive deadline. */
export function DeadlineButton({
  label,
  closedLabel,
  until,
  busy,
  run,
}: {
  label: string;
  closedLabel: string;
  until: number;
  busy: boolean;
  run: () => void;
}) {
  "use no memo"; const [, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    function sync() {
      if (disposed) return; // A queued foreground event can arrive after cleanup.
      clearTimeout(timer);
      const now = Date.now();
      setNow(now);
      if (until > now)
        timer = setTimeout(sync, Math.min(until - now, 2_147_483_647));
    }
    sync();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") sync();
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, [until]);
  if (!(Date.now() < until))
    return <Text accessibilityLiveRegion="polite">{closedLabel}</Text>;
  return (
    <Button
      label={label}
      disabled={busy}
      run={() => {
        const now = Date.now();
        if (now < until) run();
        else setNow(now);
      }}
    />
  );
}
export function Input({
  label,
  value,
  set,
  number = false,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  number?: boolean;
}) {
  return (
    <View>
      <Text style={s.body}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={set}
        autoCapitalize="none"
        keyboardType={number ? "number-pad" : "default"}
        style={s.input}
      />
    </View>
  );
}
const initial = {
  meeting: "",
  capacity: "",
  holdSeconds: "",
  reconfirmSeconds: "",
  startsAt: "",
  endsAt: "",
  requestUntil: "",
  decisionUntil: "",
  meetUntil: "",
};
const dateLabels = {
  startsAt: "Start",
  endsAt: "End",
  requestUntil: "Requests close",
  decisionUntil: "Host decisions close",
  meetUntil: "Meeting deadline",
};
const display = (time: string | number) => new Date(time).toLocaleString();

const scheduleDraft = z.object({
  form: z.object({
    meeting: z.string(),
    capacity: z.string(),
    holdSeconds: z.string(),
    reconfirmSeconds: z.string(),
    startsAt: z.string(),
    endsAt: z.string(),
    requestUntil: z.string(),
    decisionUntil: z.string(),
    meetUntil: z.string(),
  }),
  allowLate: z.boolean(),
  waitlistEnabled: z.boolean(),
  cohosts: z.array(z.string()),
  publication: z
    .object({
      activity: z.string(),
      zone: z.string(),
      allow: z.boolean(),
      publicMedia: z.boolean(),
    })
    .optional(),
});
type PublicationDraft = NonNullable<
  z.infer<typeof scheduleDraft>["publication"]
>;
export function Schedule({
  save,
  busy,
  members,
  draftScope,
  publication,
  restorePublication,
}: {
  draftScope?: string;
  publication?: PublicationDraft;
  restorePublication?: (saved: PublicationDraft) => void;
  save: (terms: DatedOuting) => void;
  busy: boolean;
  members: OutingMember[];
}) {
  const [form, setForm] = useState(initial);
  const [error, setError] = useState("");
  const [allowLate, setAllowLate] = useState(true),
    [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [cohosts, setCohosts] = useState<string[]>([]);
  const { userId } = useSession();
  const [draftMessage, setDraftMessage] = useState("");
  async function draft(op: "save" | "restore") {
    if (!draftScope || !userId) return;
    try {
      if (op === "save") {
        await saveRoamDraft(userId, draftScope, {
          form,
          allowLate,
          waitlistEnabled,
          cohosts,
          publication,
        });
        setDraftMessage("Draft saved on this device.");
        return;
      }
      const result = scheduleDraft.safeParse(
        await readRoamDraft(userId, draftScope),
      );
      if (!result.success) {
        setDraftMessage("No saved draft for this outing.");
        return;
      }
      const saved = result.data;
      setForm(saved.form);
      setAllowLate(saved.allowLate);
      setWaitlistEnabled(saved.waitlistEnabled);
      setCohosts(
        saved.cohosts.filter((id) =>
          members.some((member) => member.id === id),
        ),
      );
      if (saved.publication) restorePublication?.(saved.publication);
      setDraftMessage(
        "Draft restored. Review the meeting, audience and dates before submitting.",
      );
    } catch {
      setDraftMessage("The local draft could not be read or saved.");
    }
  }
  function submit() {
    const capacity = Number(form.capacity);
    const times = Object.fromEntries(
      Object.keys(dateLabels).map((k) => {
        const text = form[k as keyof typeof dateLabels].trim();
        const time = /(?:Z|[+-]\d\d:\d\d)$/i.test(text)
          ? Date.parse(text)
          : NaN;
        return [k, Number.isFinite(time) ? new Date(time).toISOString() : ""];
      }),
    ) as Record<keyof typeof dateLabels, string>;
    const holdSeconds = Number(form.holdSeconds),
      reconfirmSeconds = Number(form.reconfirmSeconds);
    if (
      !form.meeting.trim() ||
      [capacity, holdSeconds, reconfirmSeconds].some(
        (v) => !Number.isSafeInteger(v) || v < 1 || v > 2147483647,
      ) ||
      Object.values(times).some((t) => !t) ||
      times.startsAt >= times.endsAt ||
      times.requestUntil > times.decisionUntil ||
      times.decisionUntil > times.endsAt ||
      times.meetUntil > times.endsAt ||
      Date.parse(times.endsAt) <= Date.now()
    ) {
      setError(
        "Enter a meeting, positive guest capacity and hold durations, and ordered dates with a time zone.",
      );
      return;
    }
    setError("");
    save({
      meeting: form.meeting.trim(),
      capacity,
      holdSeconds,
      reconfirmSeconds,
      ...times,
      cohosts,
      allowLate,
      waitlistEnabled,
    });
  }
  return (
    <View style={s.group}>
      <Input
        label="Meeting point"
        value={form.meeting}
        set={(meeting) => setForm({ ...form, meeting })}
      />
      <Input
        label="Guest places"
        value={form.capacity}
        set={(capacity) => setForm({ ...form, capacity })}
        number
      />
      <Input
        label="Waitlist offer hold (seconds)"
        number
        value={form.holdSeconds}
        set={(holdSeconds) => setForm({ ...form, holdSeconds })}
      />
      <Input
        label="Changed meeting hold (seconds)"
        number
        value={form.reconfirmSeconds}
        set={(reconfirmSeconds) => setForm({ ...form, reconfirmSeconds })}
      />
      <Button
        label={
          allowLate
            ? "Late admission allowed · Turn off"
            : "Late admission closed · Turn on"
        }
        run={() => setAllowLate(!allowLate)}
      />
      <Button
        label={
          waitlistEnabled
            ? "Waitlist enabled · Turn off"
            : "Waitlist closed · Turn on"
        }
        run={() => setWaitlistEnabled(!waitlistEnabled)}
      />
      {!!members.length && (
        <Text style={s.body}>Choose any cohosts who may approve parties.</Text>
      )}
      {members.map(({ id, handle }) => (
        <Button
          key={id}
          label={`${cohosts.includes(id) ? "Remove" : "Add"} cohost ${handle ? "@" + handle : id}`}
          run={() =>
            setCohosts((prior) =>
              prior.includes(id)
                ? prior.filter((v) => v !== id)
                : [...prior, id],
            )
          }
        />
      ))}
      <Text style={s.body}>
        Use a date and time with its UTC offset, for example
        2027-01-20T14:00-05:00.
      </Text>
      {(Object.keys(dateLabels) as Array<keyof typeof dateLabels>).map((k) => (
        <Input
          key={k}
          label={dateLabels[k]}
          value={form[k]}
          set={(v) => setForm({ ...form, [k]: v })}
        />
      ))}
      {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
      {!!draftScope && (
        <>
          <Button
            label="Save draft on this device"
            run={() => void draft("save")}
          />
          <Button
            label="Restore saved draft"
            run={() => void draft("restore")}
          />
        </>
      )}
      {!!draftMessage && (
        <Text accessibilityLiveRegion="polite">{draftMessage}</Text>
      )}
      <Button label="Schedule outing" run={submit} disabled={busy} />
    </View>
  );
}

const receiptMessage: Record<string, string> = {
  moved: "The meeting was updated.",
  ended: "The outing has ended.",
  invalid_meeting_time: "Choose a future meeting deadline within the outing.",
  checked_in: "Your party checked in.",
  started: "The outing started.",
  paused: "Admissions are paused.",
  open: "Admissions are open.",
  waitlist_enabled: "New waitlist requests are open.",
  waitlist_disabled: "New waitlist requests are closed.",
  pending: "The host received the party request.",
  approved: "The approval was recorded.",
  withdrawn: "The withdrawal was recorded.",
  waitlisted: "The party joined the waitlist.",
  held: "The places are held until the offer expires.",
  waitlist:
    "There are too few places for this party. You can join the waitlist.",
  request: "Places are available. You can request them now.",
  full: "There are too few places for the whole party.",
  party_mismatch: "The party size changed. Review the current request.",
  request_changed: "This request changed. Review its current state.",
  refresh_checkpoint: "The meeting changed. Review the new meeting point.",
  traveler_must_confirm_change:
    "The traveler must accept the changed meeting first.",
  approval_closed: "Approval is closed for this request.",
  joining_closed: "The outing is closed to new requests.",
  no_active_change: "The meeting confirmation window has closed.",
  active_parties: "This outing still has active parties.",
  unpublished: "The outing was removed from public Live Plans.",
  cohost_removed: "Cohost approval access has been removed.",
};

function HostMeetingControls({
  row,
  busy,
  submit,
}: {
  row: RoamOuting;
  busy: boolean;
  submit: (row: RoamOuting, command: SeatCommand) => void;
}) {
  "use no memo"; const [mode, setMode] = useState<"move" | "end" | null>(null);
  const [meeting, setMeeting] = useState(row.meeting);
  const [until, setUntil] = useState(row.meetUntil);
  const point = meeting.trim(),
    time = Date.parse(until);
  const valid =
    point.length > 0 &&
    point.length <= 240 &&
    /(?:Z|[+-]\d\d:\d\d)$/i.test(until) &&
    Number.isFinite(time) &&
    time > Date.now() &&
    time <= Date.parse(row.endsAt) &&
    (point !== row.meeting || time !== Date.parse(row.meetUntil));
  if (mode === null)
    return (
      <View>
        <Button
          label="Move meeting"
          disabled={busy}
          run={() => {
            setMeeting(row.meeting);
            setUntil(row.meetUntil);
            setMode("move");
          }}
        />
        <Button label="End outing" disabled={busy} run={() => setMode("end")} />
      </View>
    );
  return (
    <View style={s.group}>
      {mode === "move" ? (
        <>
          <Input label="New meeting point" value={meeting} set={setMeeting} />
          <Input
            label="Meeting deadline with UTC offset"
            value={until}
            set={setUntil}
          />
          <Text style={s.body}>
            Approved guests will need to reconfirm. Checked-in guests keep their
            attendance.
          </Text>
          <Button
            label="Confirm meeting change"
            disabled={busy || !valid}
            run={() => {
              submit(row, {
                action: "move",
                meeting: point,
                meetUntil: new Date(time).toISOString(),
              });
              setMode(null);
            }}
          />
        </>
      ) : (
        <>
          <Text style={s.body}>
            End the outing at {row.meeting}? This closes admissions and releases
            active reservations.
          </Text>
          <Button
            label="Confirm end outing"
            disabled={busy}
            run={() => {
              submit(row, { action: "end" });
              setMode(null);
            }}
          />
        </>
      )}
      <Button label="Cancel" disabled={busy} run={() => setMode(null)} />
    </View>
  );
}

export function Outing({
  allowNewRequest = true,
  row,
  submit,
  busy,
}: {
  allowNewRequest?: boolean;
  row: RoamOuting;
  submit: (row: RoamOuting, cmd: SeatCommand) => void;
  busy: boolean;
}) {
  "use no memo"; const [size, setSize] = useState("1");
  const qty = Number(size),
    valid = Number.isSafeInteger(qty) && qty > 0 && qty <= row.capacity,
    mine = row.mine;
  const current =
    mine && !["expired", "withdrawn", "ended", "closed"].includes(mine.state);
  const responseDeadline =
    mine?.state === "held" && mine.checkpoint === row.checkpoint
      ? Math.min(
          Date.parse(mine.deadline),
          Date.parse(row.decisionUntil),
          Date.parse(row.meetUntil),
          Date.parse(row.endsAt),
        )
      : Date.parse(mine?.deadline ?? "");
  const apply = (label: string, cmd: SeatCommand, disabled = false) => (
    <Button
      label={label}
      disabled={busy || disabled}
      run={() => submit(row, cmd)}
    />
  );
  return (
    <View style={s.card}>
      <Text style={s.title}>{row.meeting}</Text>
      <Button
        label="Outing recap"
        run={() => router.push(("/roam/recap/" + row.id) as any)}
      />
      <Text style={s.body}>
        {display(row.startsAt)} – {display(row.endsAt)}
      </Text>
      <Text style={s.body}>
        {row.active
          ? `${row.remaining} of ${row.capacity} guest places available`
          : "Outing ended"}{" "}
        · Meeting revision {row.checkpoint}
      </Text>
      {row.active && (
        <Text style={s.body}>
          Requests close {display(row.requestUntil)}. Host decisions close{" "}
          {display(row.decisionUntil)}. Meet by {display(row.meetUntil)}.
        </Text>
      )}
      {mine && ["held", "reconfirm"].includes(mine.state) && (
        <Text style={s.body}>
          {Number.isFinite(responseDeadline)
            ? `Party response deadline ${display(responseDeadline)}.`
            : "Refresh to check the party deadline."}
        </Text>
      )}
      {mine && ["approved", "expired"].includes(mine.state) && (
        <HoldNotice
          state={mine.state}
          heldUntil={mine.heldUntil}
          style={s.body}
        />
      )}
      {row.approvers?.map((a) => (
        <Text key={a.id} style={s.body}>
          {a.role === "host" ? "Host" : "Cohost"} ·{" "}
          {a.handle ? "@" + a.handle : a.id}
        </Text>
      ))}
      {row.host && (
        <Text style={s.body}>
          {row.myRole === "host"
            ? "You host this outing."
            : "You cohost this outing."}
        </Text>
      )}
      {row.myRole === "host" &&
        row.published &&
        row.active &&
        apply("Remove from public Live Plans", { action: "unpublish" })}
      {row.host && row.active && (
        <HostMeetingControls
          key={row.checkpoint}
          row={row}
          busy={busy}
          submit={submit}
        />
      )}
      {row.host && row.active && (
        <View>
          {!row.started &&
            apply(
              "Start outing",
              { action: "start" },
              Date.now() < Date.parse(row.startsAt),
            )}
          {apply(row.open ? "Pause admissions" : "Reopen admissions", {
            action: row.open ? "pause" : "open",
          })}
          {apply(
            row.waitlistEnabled
              ? "Close new waitlisting"
              : "Allow new waitlisting",
            {
              action: row.waitlistEnabled
                ? "disable_waitlist"
                : "enable_waitlist",
            },
          )}
        </View>
      )}
      {current &&
        mine.state === "approved" &&
        !mine.heldUntil &&
        row.started &&
        Date.now() < Date.parse(row.meetUntil) &&
        apply("Check in party", {
          action: "checkin",
          requestId: mine.requestId,
        })}
      {row.active &&
        row.cohosts?.map((id) => (
          <View key={id}>
            {apply(
              `Remove cohost ${row.approvers?.find((p) => p.id === id)?.handle ?? id}`,
              {
                action: "revoke_cohost",
                cohostId: id,
              },
            )}
          </View>
        ))}
      {mine && (
        <Text style={s.title}>
          {mine.state === "held"
            ? "Last reported seat hold"
            : mine.state === "checked_in"
              ? "Checked in"
              : partyState(mine).charAt(0).toUpperCase() +
                partyState(mine).slice(1)}{" "}
          for {mine.party}
        </Text>
      )}
      {row.active && !row.host && (
        <>
          {row.canRequest &&
            ((allowNewRequest && !current) || mine?.state === "pending") && (
              <Input label="Party size" number value={size} set={setSize} />
            )}
          {row.canRequest &&
            allowNewRequest &&
            !current &&
            apply(
              qty <= row.remaining
                ? "Request places"
                : row.waitlistEnabled
                  ? "Join waitlist"
                  : "Full for this party",
              {
                action: qty <= row.remaining ? "request" : "waitlist",
                party: qty,
              },
              !valid || (qty > row.remaining && !row.waitlistEnabled),
            )}
          {current &&
            mine.state !== "checked_in" &&
            mine.checkpoint !== row.checkpoint && (
              <DeadlineButton
                label="Accept changed meeting"
                closedLabel="Meeting confirmation expired"
                until={responseDeadline}
                busy={busy}
                run={() =>
                  submit(row, {
                    action: "accept_move",
                    requestId: mine.requestId,
                  })
                }
              />
            )}
          {current &&
            mine.checkpoint === row.checkpoint &&
            mine.state === "pending" &&
            row.canRequest &&
            apply(
              "Change pending party size",
              {
                action: "resize",
                party: qty,
                expectedParty: mine.party,
                requestId: mine.requestId,
              },
              !valid || qty === mine.party,
            )}
          {current &&
            mine.checkpoint === row.checkpoint &&
            mine.state === "held" && (
              <DeadlineButton
                label={`Take offer for ${mine.party}`}
                closedLabel="Seat hold expired"
                until={responseDeadline}
                busy={busy}
                run={() =>
                  submit(row, {
                    action: "take_offer",
                    party: mine.party,
                    requestId: mine.requestId,
                  })
                }
              />
            )}
          {current &&
            apply("Withdraw party", {
              action: "withdraw",
              requestId: mine.requestId,
            })}
        </>
      )}
      {row.queue?.map((q) => (
        <View key={q.requestId}>
          <Text style={s.body}>
            {q.bookerHandle
              ? "@" + q.bookerHandle
              : "Request " + q.requestId.slice(0, 8)}{" "}
            · {q.party} guests · {q.state}
          </Text>
          {apply(
            q.state === "waitlisted"
              ? `Offer ${q.party} places`
              : `Approve party of ${q.party}`,
            {
              action: q.state === "waitlisted" ? "offer" : "approve",
              requestId: q.requestId,
              bookerId: q.bookerId,
              party: q.party,
            },
            !row.open ||
              (row.started && !row.allowLate) ||
              q.checkpoint !== row.checkpoint ||
              q.party > row.remaining,
          )}
        </View>
      ))}
    </View>
  );
}

type PanelProps = { momentId: string; canSchedule: boolean };
export function RoamOutingsPanel(props: PanelProps) {
  const { userId } = useSession();
  if (!userId) return null;
  return <OutingsForMember key={userId + props.momentId} {...props} />;
}
function OutingsForMember({ momentId, canSchedule }: PanelProps) {
  const [members, setMembers] = useState<OutingMember[]>([]);
  const [open, setOpen] = useState(false),
    [schedule, setSchedule] = useState(false),
    [rows, setRows] = useState<RoamOuting[]>([]);
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const pending = useRef(false),
    alive = useRef(true);
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function run(task?: () => Promise<string>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = task ? await task() : "";
      if (task) intent.current = null;
      const reply = await listOutings(momentId);
      if (alive.current) {
        setRows(reply.outings);
        setMembers(reply.eligibleCohosts ?? []);
        setMessage(result);
      }
    } catch (err) {
      if (alive.current) {
        setRows([]);
        setMembers([]);
        setMessage(
          err instanceof Error ? err.message : "Refresh to check this outing.",
        );
      }
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function keyFor(fingerprint: string) {
    if (intent.current?.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: uuid.v4() };
    return intent.current.key;
  }
  function act(row: RoamOuting, cmd: SeatCommand) {
    void run(async () => {
      const r = await actOnOuting(row, cmd);
      return (
        receiptMessage[r.outcome] ??
        "Refresh the outing to review its current status."
      );
    });
  }
  function save(terms: DatedOuting) {
    const id = keyFor(JSON.stringify([momentId, terms]));
    void run(async () => {
      await createOuting(momentId, id, terms);
      if (alive.current) setSchedule(false);
      return "Outing scheduled.";
    });
  }
  if (!open)
    return (
      <Button
        label="View dated outings"
        run={() => {
          setOpen(true);
          void run();
        }}
      />
    );
  return (
    <View style={s.group}>
      <InterruptedRoamActions />
      <Text style={s.title}>Dated outings</Text>
      {busy && <ActivityIndicator />}
      {!!message && (
        <Text accessibilityLiveRegion="polite" style={s.body}>
          {message}
        </Text>
      )}
      {!busy && !message && !rows.length && (
        <Text style={s.body}>No outings scheduled.</Text>
      )}
      {rows.map((row) => (
        <Outing key={row.id} row={row} submit={act} busy={busy} />
      ))}
      <Button label="Refresh outings" run={() => void run()} disabled={busy} />
      {canSchedule && (
        <Button
          label={schedule ? "Close scheduling" : "Schedule a dated outing"}
          run={() => setSchedule(!schedule)}
          disabled={busy}
        />
      )}
      {canSchedule && schedule && (
        <Schedule
          draftScope={"schedule/" + momentId}
          save={save}
          busy={busy}
          members={members}
        />
      )}
    </View>
  );
}
const s = StyleSheet.create({
  group: { gap: space.sm },
  card: {
    gap: space.xs,
    padding: space.md,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
  },
  title: { ...typeStyle.bodyStrong, color: color.ink },
  body: { ...typography.body, color: color.ink },
  link: { ...typeStyle.bodyStrong, color: color.deep },
  button: { alignSelf: "flex-start", paddingVertical: space.sm },
  input: {
    color: color.ink,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.sm,
  },
});
