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
} from "../../theme/tokens.ts"; import { formatDateTime, latinDigits, ltrText, plainNumber, tr } from '../../i18n/index.ts'; import { ltrInput } from '../../i18n/direction.ts'; import { failureWords } from '../../lib/failureWords.ts'; import { roamWord } from '../roam/roamWords.ts';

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
  number = false, moment = false,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  number?: boolean; /** A date typed as "2027-01-20T14:00-05:00", in every language from left to right. */ moment?: boolean;
}) {
  return (
    <View>
      <Text style={s.body}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={moment ? (v) => set(latinDigits(v)) : set}
        autoCapitalize="none"
        keyboardType={number ? "number-pad" : "default"}
        style={[s.input, moment && ltrInput()]}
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
  startsAt: tr('gems.startTime'),
  endsAt: tr('gems.endTime'),
  requestUntil: tr('gems.requestsClose'),
  decisionUntil: tr('gems.hostDecisionsClose'),
  meetUntil: tr('gems.meetingDeadline'),
};
const display = (time: string | number) => formatDateTime(time);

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
        setDraftMessage(tr('gems.draftSavedDevice'));
        return;
      }
      const result = scheduleDraft.safeParse(
        await readRoamDraft(userId, draftScope),
      );
      if (!result.success) {
        setDraftMessage(tr('gems.noSavedDraftOuting'));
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
        tr('gems.draftRestoredReviewMeetingAudienceDates'),
      );
    } catch {
      setDraftMessage(tr('gems.theLocalDraftCouldNotReadSaved'));
    }
  }
  function submit() {
    const capacity = Number(plainNumber(form.capacity, 0));
    const times = Object.fromEntries(
      Object.keys(dateLabels).map((k) => {
        const text = form[k as keyof typeof dateLabels].trim();
        const time = /(?:Z|[+-]\d\d:\d\d)$/i.test(text)
          ? Date.parse(text)
          : NaN;
        return [k, Number.isFinite(time) ? new Date(time).toISOString() : ""];
      }),
    ) as Record<keyof typeof dateLabels, string>;
    const holdSeconds = Number(plainNumber(form.holdSeconds, 0)),
      reconfirmSeconds = Number(plainNumber(form.reconfirmSeconds, 0));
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
        tr('gems.enterMeetingPositiveGuestCapacityHold'),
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
        label={tr('gems.meetingPoint')}
        value={form.meeting}
        set={(meeting) => setForm({ ...form, meeting })}
      />
      <Input
        label={tr('gems.guestPlaces')}
        value={form.capacity}
        set={(capacity) => setForm({ ...form, capacity })}
        number
      />
      <Input
        label={tr('gems.waitlistOfferHoldSeconds')}
        number
        value={form.holdSeconds}
        set={(holdSeconds) => setForm({ ...form, holdSeconds })}
      />
      <Input
        label={tr('gems.changedMeetingHoldSeconds')}
        number
        value={form.reconfirmSeconds}
        set={(reconfirmSeconds) => setForm({ ...form, reconfirmSeconds })}
      />
      <Button
        label={
          allowLate
            ? tr('gems.lateAdmissionAllowedTurnOff')
            : tr('gems.lateAdmissionClosedTurn')
        }
        run={() => setAllowLate(!allowLate)}
      />
      <Button
        label={
          waitlistEnabled
            ? tr('gems.waitlistEnabledTurnOff')
            : tr('gems.waitlistClosedTurnOn')
        }
        run={() => setWaitlistEnabled(!waitlistEnabled)}
      />
      {!!members.length && (
        <Text style={s.body}>{tr('gems.chooseAnyCohostsWhoMayApproveParties')}</Text>
      )}
      {members.map(({ id, handle }) => (
        <Button
          key={id}
          label={cohosts.includes(id) ? tr('gems.removeCohost', { id: handle ? "@" + handle : id }) : tr('gems.addCohost', { id: handle ? "@" + handle : id })}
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
        {tr('gems.useDateTimeUtcOffsetExample2027')
}
      </Text>
      {(Object.keys(dateLabels) as Array<keyof typeof dateLabels>).map((k) => (
        <Input
          key={k}
          label={dateLabels[k]}
          value={form[k]}
          set={(v) => setForm({ ...form, [k]: v })} moment
        />
      ))}
      {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
      {!!draftScope && (
        <>
          <Button
            label={tr('gems.saveDraftDevice')}
            run={() => void draft("save")}
          />
          <Button
            label={tr('gems.restoreSavedDraft')}
            run={() => void draft("restore")}
          />
        </>
      )}
      {!!draftMessage && (
        <Text accessibilityLiveRegion="polite">{draftMessage}</Text>
      )}
      <Button label={tr('gems.scheduleOuting')} run={submit} disabled={busy} />
    </View>
  );
}

const receiptMessage: Record<string, string> = {
  moved: tr('gems.theMeetingWasUpdated'),
  ended: tr('gems.theOutingHasEnded'),
  invalid_meeting_time: tr('gems.chooseFutureMeetingDeadlineWithinOuting'),
  checked_in: tr('gems.yourPartyCheckedIn'),
  started: tr('gems.theOutingStarted'),
  paused: tr('gems.admissionsArePaused'),
  open: tr('gems.admissionsAreOpen'),
  waitlist_enabled: tr('gems.newWaitlistRequestsOpen'),
  waitlist_disabled: tr('gems.newWaitlistRequestsClosed'),
  pending: tr('gems.theHostReceivedPartyRequest'),
  approved: tr('gems.theApprovalWasRecorded'),
  withdrawn: tr('gems.theWithdrawalWasRecorded'),
  waitlisted: tr('gems.thePartyJoinedWaitlist'),
  held: tr('gems.thePlacesHeldUntilOfferExpires'),
  waitlist:
    tr('gems.thereTooFewPlacesPartyCanJoin'),
  request: tr('gems.placesAvailableCanRequestThemNow'),
  full: tr('gems.thereTooFewPlacesWholeParty'),
  party_mismatch: tr('gems.thePartySizeChangedReviewCurrentRequest'),
  request_changed: tr('gems.thisRequestChangedReviewCurrentState'),
  refresh_checkpoint: tr('gems.theMeetingChangedReviewNewMeetingPoint'),
  traveler_must_confirm_change:
    tr('gems.theTravelerMustAcceptChangedMeeting'),
  approval_closed: tr('gems.approvalClosedRequest'),
  joining_closed: tr('gems.theOutingClosedNewRequests'),
  no_active_change: tr('gems.theMeetingConfirmationWindowHasClosed'),
  active_parties: tr('gems.thisOutingStillHasActiveParties'),
  unpublished: tr('gems.theOutingRemovedFromPublicLivePlans'),
  cohost_removed: tr('gems.cohostApprovalAccessHasBeenRemoved'),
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
          label={tr('gems.moveMeeting')}
          disabled={busy}
          run={() => {
            setMeeting(row.meeting);
            setUntil(row.meetUntil);
            setMode("move");
          }}
        />
        <Button label={tr('gems.endOuting')} disabled={busy} run={() => setMode("end")} />
      </View>
    );
  return (
    <View style={s.group}>
      {mode === "move" ? (
        <>
          <Input label={tr('gems.newMeetingPoint')} value={meeting} set={setMeeting} />
          <Input
            label={tr('gems.meetingDeadlineUtcOffset')}
            value={until}
            set={setUntil} moment
          />
          <Text style={s.body}>
            {tr('gems.approvedGuestsWillNeedReconfirmChecked')
}
          </Text>
          <Button
            label={tr('gems.confirmMeetingChange')}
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
            {tr('gems.endOutingClosesAdmissionsReleasesActive', { meeting: row.meeting })
}
          </Text>
          <Button
            label={tr('gems.confirmEndOuting')}
            disabled={busy}
            run={() => {
              submit(row, { action: "end" });
              setMode(null);
            }}
          />
        </>
      )}
      <Button label={tr('common.cancel')} disabled={busy} run={() => setMode(null)} />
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
  const qty = Number(plainNumber(size, 0)),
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
        label={tr('gems.outingRecap2')}
        run={() => router.push(("/roam/recap/" + row.id) as any)}
      />
      <Text style={s.body}>
        {display(row.startsAt)} – {display(row.endsAt)}
      </Text>
      <Text style={s.body}>
        {row.active ? tr('gems.ofGuestPlacesAvailableMeetingRevision', { remaining: row.remaining, capacity: row.capacity, checkpoint: row.checkpoint }) : tr('gems.outingEndedMeetingRevision', { checkpoint: row.checkpoint })


}
      </Text>
      {row.active && (
        <Text style={s.body}>
          {tr('gems.requestsCloseHostDecisionsCloseMeet', { display: display(row.requestUntil), display2: display(row.decisionUntil), display3: display(row.meetUntil) })
}
        </Text>
      )}
      {mine && ["held", "reconfirm"].includes(mine.state) && (
        <Text style={s.body}>
          {Number.isFinite(responseDeadline)
            ? tr('gems.partyResponseDeadline', { display: display(responseDeadline) })
            : tr('gems.refreshCheckPartyDeadline')}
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
          {a.role === "host" ? tr('gems.host') : tr('gems.cohost')} ·{" "}
          {ltrText(a.handle ? "@" + a.handle : a.id)}
        </Text>
      ))}
      {row.host && (
        <Text style={s.body}>
          {row.myRole === "host"
            ? tr('gems.youHostThisOuting')
            : tr('gems.youCohostThisOuting')}
        </Text>
      )}
      {row.myRole === "host" &&
        row.published &&
        row.active &&
        apply(tr('gems.removeFromPublicLivePlans'), { action: "unpublish" })}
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
              tr('gems.startOuting'),
              { action: "start" },
              Date.now() < Date.parse(row.startsAt),
            )}
          {apply(row.open ? tr('gems.pauseAdmissions') : tr('gems.reopenAdmissions'), {
            action: row.open ? "pause" : "open",
          })}
          {apply(
            row.waitlistEnabled
              ? tr('gems.closeNewWaitlisting')
              : tr('gems.allowNewWaitlisting'),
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
        apply(tr('gems.checkInParty'), {
          action: "checkin",
          requestId: mine.requestId,
        })}
      {row.active &&
        row.cohosts?.map((id) => (
          <View key={id}>
            {apply(
              tr('gems.removeCohost2', { handle: row.approvers?.find((p) => p.id === id)?.handle ?? id }),
              {
                action: "revoke_cohost",
                cohostId: id,
              },
            )}
          </View>
        ))}
      {mine && (
        <Text style={s.title}>
          {tr('gems.stateFor', { state: mine.state === "held"
            ? tr('gems.lastReportedSeatHold')
            : mine.state === "checked_in"
              ? tr('gems.checkedIn')
              : partyState(mine).charAt(0).toUpperCase() +
                partyState(mine).slice(1), count: mine.party })
}
        </Text>
      )}
      {row.active && !row.host && (
        <>
          {row.canRequest &&
            ((allowNewRequest && !current) || mine?.state === "pending") && (
              <Input label={tr('gems.partySize')} number value={size} set={setSize} />
            )}
          {row.canRequest &&
            allowNewRequest &&
            !current &&
            apply(
              qty <= row.remaining
                ? tr('gems.requestPlaces')
                : row.waitlistEnabled
                  ? tr('gems.joinWaitlist')
                  : tr('gems.fullForThisParty'),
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
                label={tr('gems.acceptChangedMeeting')}
                closedLabel={tr('gems.meetingConfirmationExpired')}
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
              tr('gems.changePendingPartySize'),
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
                label={tr('gems.takeOfferFor', { count: mine.party })}
                closedLabel={tr('gems.seatHoldExpired')}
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
            apply(tr('gems.withdrawParty'), {
              action: "withdraw",
              requestId: mine.requestId,
            })}
        </>
      )}
      {row.queue?.map((q) => (
        <View key={q.requestId}>
          <Text style={s.body}>
            {q.bookerHandle ? tr('gems.guests', { handle: "@" + q.bookerHandle, count: q.party, state: roamWord(q.state) }) : tr('gems.requestGuests', { requestId: q.requestId.slice(0, 8), count: q.party, state: roamWord(q.state) })


}
          </Text>
          {apply(
            q.state === "waitlisted"
              ? tr('gems.offerPlaces', { count: q.party })
              : tr('gems.approvePartyOf', { count: q.party }),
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
          err instanceof Error ? failureWords(err.message) : tr('gems.refreshCheckOuting'),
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
        tr('gems.refreshOutingReviewCurrentStatus')
      );
    });
  }
  function save(terms: DatedOuting) {
    const id = keyFor(JSON.stringify([momentId, terms]));
    void run(async () => {
      await createOuting(momentId, id, terms);
      if (alive.current) setSchedule(false);
      return tr('gems.outingScheduled');
    });
  }
  if (!open)
    return (
      <Button
        label={tr('gems.viewDatedOutings')}
        run={() => {
          setOpen(true);
          void run();
        }}
      />
    );
  return (
    <View style={s.group}>
      <InterruptedRoamActions />
      <Text style={s.title}>{tr('gems.datedOutings')}</Text>
      {busy && <ActivityIndicator />}
      {!!message && (
        <Text accessibilityLiveRegion="polite" style={s.body}>
          {message}
        </Text>
      )}
      {!busy && !message && !rows.length && (
        <Text style={s.body}>{tr('gems.noOutingsScheduled')}</Text>
      )}
      {rows.map((row) => (
        <Outing key={row.id} row={row} submit={act} busy={busy} />
      ))}
      <Button label={tr('gems.refreshOutings')} run={() => void run()} disabled={busy} />
      {canSchedule && (
        <Button
          label={schedule ? tr('gems.closeScheduling') : tr('gems.scheduleADatedOuting')}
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
