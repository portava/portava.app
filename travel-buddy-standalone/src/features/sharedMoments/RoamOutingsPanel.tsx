import { z } from "zod";
import { readRoamDraft, saveRoamDraft } from "../../services/roamRecovery.ts";
import { router } from "expo-router";
import { InterruptedRoamActions } from "../roam/InterruptedRoamActions.tsx";
import { HoldNotice, partySign, queueWords } from "../roam/HoldNotice.tsx";
import { receiptMessage } from "../roam/receiptWords.ts"; import { datedOutingName } from "../roam/outingNames.ts";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { AtSign, CalendarPlus, Clock, DoorOpen, Users } from "lucide-react-native";
import { useSession } from "../../context/SessionContext.tsx"; import { errorCopy } from "../../lib/errorCopy.ts"; import { answerPlace, type Pressed } from "../roam/answerPlace.ts"; import { primaryIdentityText } from "../../lib/displayIdentity.ts";
import { uuid } from "expo-modules-core";
import { MinutesInput, WhenInput } from "../trips/shared/PlainInputs.tsx";
import {
  actOnOuting,
  createOuting,
  listOutings,
  type DatedOuting,
  type OutingMember,
  type RoamOuting,
  type SeatCommand,
} from "../../services/roamOutings.ts";
import { brand, corner } from "../../theme/brand.ts";
import { OutingTicket, RoamButton, RoamField, RoamNotice, RoamSwitch, hourBeside, places, readable, roam, type TicketFact, type Tone } from "../roam/roamLook.tsx";
import { dayTime } from "../../lib/dateTime/dayTime.ts";

export const Button = RoamButton;
/** The owner still decides admission. Recheck at tap time as a suspended
 * JavaScript timer may resume after the action's exclusive deadline. */
export function DeadlineButton({
  label, spoken,
  closedLabel,
  until,
  busy,
  run,
  tone = "ink",
  closedStyle,
}: {
  label: string; /** Which outing, where several stand on the page. */ spoken?: string;
  closedLabel: string;
  until: number;
  busy: boolean;
  run: () => void;
  /** Against the ground it stands on. */
  tone?: Tone;
  closedStyle?: StyleProp<TextStyle>;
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
    return <Text accessibilityLiveRegion="polite" style={[s.closed, closedStyle]}>{closedLabel}</Text>;
  return (
    <Button
      tone={tone}
      label={label} spoken={spoken}
      disabled={busy}
      run={() => {
        const now = Date.now();
        if (now < until) run();
        else setNow(now);
      }}
    />
  );
}
export const Input = RoamField;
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
const display = (time: string | number) => dayTime(time);
/** An hour of this outing, with its day where that is another one than that of the start. */
const beside = (time: string, row: RoamOuting) =>
  readable(time) && readable(row.startsAt) ? hourBeside(time, row.startsAt) : display(time);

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
        "Fill in the meeting point, the guest places, both numbers of minutes and every time. The end is the latest of the times, and requests close before the host's decisions do.",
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
    <View style={roam.fields}>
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
      <MinutesInput
        label="Minutes a freed place is held for the next in line"
        value={form.holdSeconds}
        set={(holdSeconds) => setForm({ ...form, holdSeconds })}
      />
      <MinutesInput
        label="Minutes guests have to confirm a changed meeting"
        value={form.reconfirmSeconds}
        set={(reconfirmSeconds) => setForm({ ...form, reconfirmSeconds })}
      />
      <RoamSwitch
        label="Allow late admission"
        on={allowLate}
        run={() => setAllowLate(!allowLate)}
      />
      <RoamSwitch
        label="Keep a waitlist"
        on={waitlistEnabled}
        run={() => setWaitlistEnabled(!waitlistEnabled)}
      />
      {!!members.length && (
        <Text style={roam.strong}>Choose any cohosts who may approve parties.</Text>
      )}
      {members.map(({ id, handle }) => (
        <Button
          key={id}
          tone={cohosts.includes(id) ? "ink" : "soft"}
          wide={false}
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
      {(Object.keys(dateLabels) as Array<keyof typeof dateLabels>).map((k) => (
        <WhenInput
          key={k}
          label={dateLabels[k]}
          value={form[k]}
          set={(v) => setForm((now) => ({ ...now, [k]: v }))}
          testID={`outing-${k}`}
        />
      ))}
      {!!error && <RoamNotice><Text style={roam.strong} accessibilityLiveRegion="polite">{error}</Text></RoamNotice>}
      <Button tone="main" icon={CalendarPlus} label="Schedule outing" run={submit} disabled={busy} />
      {!!draftScope && (
        <View style={roam.acts}>
          <Button
            label="Save draft on this device"
            run={() => void draft("save")}
          />
          <Button
            label="Restore saved draft"
            run={() => void draft("restore")}
          />
        </View>
      )}
      {!!draftMessage && (
        <Text style={roam.strong} accessibilityLiveRegion="polite">{draftMessage}</Text>
      )}
    </View>
  );
}

function HostMeetingControls({
  row, name,
  busy,
  submit,
}: {
  row: RoamOuting; name: string;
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
      <View style={roam.acts}>
        <Button
          tone="paper" spoken={name}
          label="Move meeting"
          disabled={busy}
          run={() => {
            setMeeting(row.meeting);
            setUntil(row.meetUntil);
            setMode("move");
          }}
        />
        <Button tone="paper" label="End outing" spoken={name} disabled={busy} run={() => setMode("end")} />
      </View>
    );
  return (
    <View style={roam.inset}>
      {mode === "move" ? (
        <>
          <Input label="New meeting point" spoken={name} value={meeting} set={setMeeting} />
          <WhenInput
            label="Meet by"
            value={until}
            set={setUntil}
            testID="outing-move-until"
          />
          <Text style={roam.text}>
            Approved guests will need to reconfirm. Checked-in guests keep their
            attendance.
          </Text>
          <Button
            tone="ink" spoken={name}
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
          <Text style={roam.strong}>
            End the outing at {row.meeting}? This closes admissions and releases
            active reservations.
          </Text>
          <Button
            tone="ink" spoken={name}
            label="Confirm end outing"
            disabled={busy}
            run={() => {
              submit(row, { action: "end" });
              setMode(null);
            }}
          />
        </>
      )}
      <Button label="Cancel" spoken={name} disabled={busy} run={() => setMode(null)} />
    </View>
  );
}

/** Until when a party can answer: an offer of places ends early when the outing's own times do. */
const partyDeadline = ({ mine, ...row }: RoamOuting) =>
  mine?.state === "held" && mine.checkpoint === row.checkpoint
    ? Math.min(
        Date.parse(mine.deadline),
        Date.parse(row.decisionUntil),
        Date.parse(row.meetUntil),
        Date.parse(row.endsAt),
      )
    : Date.parse(mine?.deadline ?? "");

/** What a guest can do at an outing: ask for places, answer a changed meeting or an offer, check in, withdraw. */
export function GuestSteps({
  row, name,
  submit,
  busy,
  allowNewRequest = true,
  withdraw = true,
}: {
  row: RoamOuting; /** Which outing, where several stand on the page. */ name?: string;
  submit: (row: RoamOuting, cmd: SeatCommand) => void;
  busy: boolean;
  allowNewRequest?: boolean;
  /** Off where the page shows its own way to withdraw. */
  withdraw?: boolean;
}) {
  "use no memo"; const [size, setSize] = useState("1");
  const qty = Number(size),
    valid = Number.isSafeInteger(qty) && qty > 0 && qty <= row.capacity,
    mine = row.mine;
  const current =
    mine && !["expired", "withdrawn", "ended", "closed"].includes(mine.state);
  const responseDeadline = partyDeadline(row);
  const apply = (label: string, cmd: SeatCommand, disabled = false, tone: Tone = "paper") => (
    <Button
      tone={tone} spoken={name}
      label={label}
      disabled={busy}
      missing={disabled}
      run={() => submit(row, cmd)}
    />
  );
  return (
    <>
      {current &&
        mine.state === "approved" &&
        !mine.heldUntil &&
        row.started &&
        Date.now() < Date.parse(row.meetUntil) &&
        apply("Check in party", {
          action: "checkin",
          requestId: mine.requestId,
        }, false, "main")}
      {row.active && !row.host && (
        <>
          {row.canRequest &&
            ((allowNewRequest && !current) || mine?.state === "pending") && (
              <Input label="Party size" spoken={name} number value={size} set={setSize} />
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
              "main",
            )}
          {current &&
            mine.state !== "checked_in" &&
            mine.checkpoint !== row.checkpoint && (
              <DeadlineButton
                tone="main" spoken={name}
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
              "ink",
            )}
          {current &&
            mine.checkpoint === row.checkpoint &&
            mine.state === "held" && (
              <DeadlineButton
                tone="main" spoken={name}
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
          {withdraw && current &&
            apply("Withdraw party", {
              action: "withdraw",
              requestId: mine.requestId,
            })}
        </>
      )}
    </>
  );
}

export function Outing({
  allowNewRequest = true,
  row,
  submit,
  busy, said = "", place = null,
}: {
  allowNewRequest?: boolean;
  row: RoamOuting;
  submit: (row: RoamOuting, cmd: SeatCommand) => void;
  busy: boolean; /** The answer to the last press on this card. */ said?: string; place?: ReturnType<typeof answerPlace>;
}) {
  "use no memo"; const mine = row.mine, name = datedOutingName(row);
  const responseDeadline = partyDeadline(row);
  const apply = (label: string, cmd: SeatCommand, disabled = false, tone: Tone = "paper", spoken = name) => (
    <Button
      tone={tone} spoken={spoken}
      label={label}
      disabled={busy}
      missing={disabled}
      run={() => submit(row, cmd)}
    />
  );
  const running = row.active && row.started;
  const facts: TicketFact[] = [
    {
      icon: Users,
      strong: true,
      text: row.active
        ? `${row.remaining} of ${row.capacity} guest places available`
        : "Outing ended",
    },
    ...(row.active
      ? [
          { icon: Clock, strong: true, text: `Meet by ${beside(row.meetUntil, row)}` },
          { icon: DoorOpen, text: `Requests close ${beside(row.requestUntil, row)}. Host decisions close ${beside(row.decisionUntil, row)}.` },
        ]
      : []),
    ...(row.approvers?.length
      ? [{ icon: AtSign, text: row.approvers.map((a) => `${a.role === "host" ? "Host" : "Cohost"} · ${a.handle ? "@" + a.handle : a.id}`).join("\n") }]
      : []),
  ];
  return (
    <View style={s.card}>
      <OutingTicket
        paper={!row.active ? "past" : running ? "now" : "ahead"}
        sign={mine ? partySign(mine) : undefined}
        title={row.meeting}
        startsAt={row.startsAt}
        endsAt={row.endsAt}
        facts={facts}
      />
      <View style={s.rest}>
        {mine && ["held", "reconfirm"].includes(mine.state) && (
          <RoamNotice icon={Clock}>
            <Text style={roam.strong}>
              {Number.isFinite(responseDeadline)
                ? `Party response deadline ${display(responseDeadline)}.`
                : "Refresh to check the party deadline."}
            </Text>
          </RoamNotice>
        )}
        {mine && ["approved", "expired"].includes(mine.state) && (
          <HoldNotice
            state={mine.state}
            heldUntil={mine.heldUntil}
            boxed
          />
        )}
        <GuestSteps row={row} name={name} submit={submit} busy={busy} allowNewRequest={allowNewRequest} />
        {row.host && (
          <Text style={roam.strong}>
            {row.myRole === "host"
              ? "You host this outing."
              : "You cohost this outing."}
          </Text>
        )}
        {place === "parties" && <Told>{said}</Told>}
        {row.queue?.map((q) => (
          <View key={q.requestId} style={roam.inset}>
            <Text style={roam.strong}>
              {q.bookerHandle
                ? "@" + q.bookerHandle
                : "A traveler"}{" "}
              · {q.party} {q.party === 1 ? "guest" : "guests"} · {queueWords(q, row.checkpoint)}
            </Text>
            {apply(
              q.state === "waitlisted"
                ? `Offer ${places(q.party)}`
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
              "ink", `${q.bookerHandle ? "@" + q.bookerHandle : "a traveler"}, ${name}`,
            )}
          </View>
        ))}
        {row.host && row.active && !row.started &&
          apply(
            "Start outing",
            { action: "start" },
            Date.now() < Date.parse(row.startsAt),
            "main",
          )}
        {row.host && row.active && (
          <HostMeetingControls
            key={row.checkpoint}
            row={row} name={name}
            busy={busy}
            submit={submit}
          />
        )}
        <View style={roam.acts}>
          {/* Nothing can be added to a recap before the server says that the outing has begun. */}
          {row.started && <Button tone="paper" label="Outing recap" spoken={name}
            run={() => router.push(("/roam/recap/" + row.id) as any)}
          />}
          {row.host && row.active && (
            <>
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
            </>
          )}
          {row.myRole === "host" &&
            row.published &&
            row.active &&
            apply("Remove from public Live Plans", { action: "unpublish" })}
          {row.active &&
            row.cohosts?.map((id) => (
              <React.Fragment key={id}>
                {apply(
                  `Remove cohost ${primaryIdentityText(row.approvers?.find((p) => p.id === id), id)}`,
                  {
                    action: "revoke_cohost",
                    cohostId: id,
                  },
                )}
              </React.Fragment>
            ))}
        </View>
        {place === "foot" && <Told>{said}</Told>}
      </View>
    </View>
  );
}
function Told({ children }: { children: string }) {
  return children ? <RoamNotice><Text accessibilityLiveRegion="polite" style={roam.strong}>{children}</Text></RoamNotice> : null;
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
  const [message, setMessage] = useState(""), [pressed, setPressed] = useState<Pressed | null>(null),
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
  async function run(task?: () => Promise<string>, at: Pressed | null = null) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setPressed(at);
    setMessage(""); let result = "", went = true;
    try {
      if (task) await task().then((words) => { result = words; intent.current = null; }, (err: unknown) => {
        // The outings stay. They are read again below, so that they show how it stands now.
        went = false; result = errorCopy(err, "We could not confirm this. Refresh to see how it stands.");
        if (alive.current) setMessage(result);
      });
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
          // That the list then cannot be read does not make an answer unknown.
          result ? went ? `${result} The outings could not be loaded. Refresh to see them.` : result
            : errorCopy(err, "The outings could not be loaded. Please try again."),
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
        "Refresh to see how this outing stands."
      );
    }, { outing: row.id, action: cmd.action });
  }
  function save(terms: DatedOuting) {
    const id = keyFor(JSON.stringify([momentId, terms]));
    void run(async () => {
      await createOuting(momentId, id, terms);
      if (alive.current) setSchedule(false);
      return "Outing scheduled.";
    }, { outing: null, action: "schedule" });
  }
  if (!open)
    return (
      <Button
        tone="ink"
        label="View dated outings"
        run={() => {
          setOpen(true);
          void run();
        }}
      />
    );
  const onCard = rows.some((row) => answerPlace(pressed, row.id)), below = pressed?.action === "schedule" && rows.length > 0;
  return (
    <View style={s.group}>
      <InterruptedRoamActions />
      <Text accessibilityRole="header" style={[roam.chapter, s.chapter]}>Dated outings</Text>
      {busy && <ActivityIndicator color={brand.ink} />}
      {!onCard && !below && <Told>{message}</Told>}
      {!busy && !message && !rows.length && (
        <Text style={roam.text}>No outings scheduled.</Text>
      )}
      {rows.map((row) => (
        <Outing key={row.id} row={row} submit={act} busy={busy} said={message} place={answerPlace(pressed, row.id)} />
      ))}
      <View style={roam.acts}>
        <Button label="Refresh outings" run={() => void run()} disabled={busy} />
        {canSchedule && (
          <Button
            label={schedule ? "Close scheduling" : "Schedule a dated outing"}
            run={() => setSchedule(!schedule)}
            disabled={busy}
          />
        )}
      </View>
      {canSchedule && schedule && (
        <Schedule
          draftScope={"schedule/" + momentId}
          save={save}
          busy={busy}
          members={members}
        />
      )}
      {below && <Told>{message}</Told>}
    </View>
  );
}
const s = StyleSheet.create({
  group: { gap: 14 },
  /** The page around it has its own margin. */
  chapter: { paddingHorizontal: 0, marginTop: 6 },
  card: { borderRadius: corner.card, overflow: "hidden", backgroundColor: brand.soft },
  rest: { padding: 16, gap: 12 },
  closed: { ...StyleSheet.flatten(roam.strong), minHeight: 46, paddingVertical: 12 },
});
