/**
 * Telegraph §15.2 — safety mode PROMOTES and DE-PRIORITIZES, on the screen.
 *
 * census-telegraph T218: "§15.2's promotion list now EXISTS as server-side
 * data in the spec's own order … It stays W for exactly the half the row names:
 * NOTHING REORDERS." This is the half that reorders. While the conversation's
 * safety mode is raised, the affordances §15.2 names move to the top of the
 * conversation, in the order the SERVER served them — trusted contact, current
 * status, official help, route/return, call, block/report, location scope —
 * and the screen is told to put entertainment out of the way.
 *
 * WHAT IT DOES NOT DECIDE. It does not compute the mode (the server derives it
 * from what people said) and it does not invent an order (it renders the list
 * it was handed, top to bottom). An affordance id this build does not know is
 * skipped rather than guessed at, and an affordance the screen cannot perform
 * (no callback passed) is not drawn: an inert safety button is worse than none.
 *
 * A FAILED READ IS NOT A CALM CONVERSATION. A refresh that fails while the mode
 * is raised keeps the raised bar on screen — the last thing measured — rather
 * than clearing it. Only a successful NORMAL answer takes it down. A first read
 * that fails draws nothing, because nothing was ever measured; the screen's
 * ordinary safety controls (header call, the safety sheet) are untouched.
 * NORMAL does not take down what belongs to the person: the notice that their
 * own call for help failed, with a way to get help beside it, and a sheet they
 * have open.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { ShieldAlert } from 'lucide-react-native'; import { say, pressedLook } from '../ui/look.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { StripPlace } from '../ui/StripPlace.tsx';
import { showAlert } from '../../../lib/showAlert.ts';
import { captureObservedOwnerSnapshot, currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { ANONYMOUS_VIEWER } from '../../../services/discoveryViewerScope.ts';
import { NEED_HELP_EMERGENCY } from '../../../components/circle/needHelpCopy.ts';
import { sendTypedMessage } from '../kinds/kindsApi.ts';
import { alreadyThere } from '../kinds/otherShares.ts';
import { EmergencyHelpSheet } from '../../../components/safeReturn/EmergencyHelpSheet.tsx';
import { SafeReturnSetupSheet } from '../../../components/safeReturn/SafeReturnSetupSheet.tsx';
import { endSafeReturnCheck, SAFE_RETURN_CHECKING, useSafeReturnSetup } from '../../../components/safeReturn/useSafeReturnSetup.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  deprioritizesEntertainment,
  fetchSafetyMode,
  isSafetyRaised,
  type SafetyModeResponse,
} from './safetyModeApi.ts';

export const EMERGENCY_CONTACTS_ROUTE = '/profile/edit/emergency-contacts';

const STATUS_UNCONFIRMED = 'We could not confirm your status. Check the conversation before sending it again.';

/** Either mark says that a status may be in the chat. Every other answer is a refusal, given before anything was stored. */
const mayBeInChat = (failed: { error: string; unconfirmed?: true }) => failed.unconfirmed === true || failed.error === 'unconfirmed';

/**
 * The login that sent the call for help has ended. After signing out, or in again, the same
 * person still needs the outcome. Another account is told nothing, also when it signs in while
 * the notice is open. The notice is a dialog, because a new login mounts this bar again, and it
 * offers no second send.
 */
function tellHelpAfterLogin(account: string | undefined, unconfirmed: boolean) {
  const viewer = currentAccountKey();
  if (viewer !== account && viewer !== ANONYMOUS_VIEWER && viewer !== undefined) return;
  const outcome = unconfirmed ? 'we could not confirm your request for help' : 'your request for help was not sent';
  showAlert('Request for help', `Your sign-in changed and ${outcome}. Contact someone you trust directly.\n\n${NEED_HELP_EMERGENCY}`,
    undefined, { account: account ?? null });
}

export interface SafetyModeBarProps {
  threadId: string;
  /** Changes when the conversation changes (e.g. the newest message id); a change re-reads the mode. */
  refreshKey?: string | null;
  /** Test seam: render this instead of fetching. */
  initialResponse?: SafetyModeResponse | null;
  /** §15.2 CALL. Absent → not drawn. */
  onCall?: () => void;
  /** §15.2 BLOCK_OR_REPORT. Absent → not drawn. */
  onBlockOrReport?: () => void;
  /** §15.2 LOCATION_SCOPE. Absent → not drawn. */
  onLocationScope?: () => void;
  /** Told whenever the measured mode changes, so the screen can put entertainment away. */
  onModeChange?: (state: { raised: boolean; deprioritizeEntertainment: boolean }) => void;
  /**
   * Who `raisedBy` is, as the conversation stream shows that person ("You" for
   * the viewer). Null or absent → "Someone": the bar invents no name and looks
   * nothing up (re-verification R2 — in a group, "Someone asked for help" left
   * everybody asking who).
   */
  senderLabel?: (userId: string) => string | null; /** A status may be in the chat although no answer said so: read the chat again. */ onUnconfirmed?: () => void;
}

export function SafetyModeBar(props: SafetyModeBarProps) {
  return <SafetyBarWithSheets key={props.threadId} {...props} />;
}

/**
 * A call for help is read by itself. So it stands above a conversation also when only the messages could not be read,
 * with everything in it that needs nothing else of that page.
 */
export function SafetyWithoutMessages({ threadId }: { threadId: string }) {
  return <StripPlace urgent safety={<SafetyModeBar threadId={threadId} />}>{null}</StripPlace>;
}

/** Holds both sheets apart from the bar: an open one stays until the person closes it, whatever the mode becomes. */
function SafetyBarWithSheets(props: SafetyModeBarProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  const { open, checking, isTelling, sheet } = useSafeReturnSetup();
  /** A Safe Return check on its way, here or in the panel below, would open its form, or its answer, over what is opened now. */
  const instead = (show: () => void) => () => { sheet.onClose(); endSafeReturnCheck(); show(); };
  return (
    <>
      <ConversationSafetyBar
        {...props}
        onEmergencyHelp={instead(() => setHelpOpen(true))}
        onCall={props.onCall && instead(props.onCall)}
        onBlockOrReport={props.onBlockOrReport && instead(props.onBlockOrReport)}
        onLocationScope={props.onLocationScope && instead(props.onLocationScope)}
        onSafeReturn={open}
        safeReturnChecking={checking}
        sheetOpen={helpOpen || sheet.visible}
        isTimerDialogOpen={isTelling}
      />
      <EmergencyHelpSheet
        visible={helpOpen}
        onClose={() => setHelpOpen(false)}
        onMessageTrustedCircle={() => {
          setHelpOpen(false);
          router.push(EMERGENCY_CONTACTS_ROUTE);
        }}
      />
      <SafeReturnSetupSheet {...sheet} suggestionReason="Someone in this conversation raised a safety concern." />
    </>
  );
}

interface SheetControls {
  onEmergencyHelp: () => void;
  onSafeReturn: () => void;
  /** Safe Return is looking for a timer that is already open. */
  safeReturnChecking: boolean;
  /** A sheet covers the bar, or will as soon as that check ends. */
  sheetOpen: boolean;
  /** The dialog about a found or started timer is open over the bar, or about to be. */
  isTimerDialogOpen: () => boolean;
}

function ConversationSafetyBar({
  threadId,
  refreshKey = null,
  initialResponse = null,
  onCall,
  onBlockOrReport,
  onLocationScope,
  onModeChange,
  senderLabel,
  onUnconfirmed,
  onEmergencyHelp,
  onSafeReturn,
  safeReturnChecking,
  sheetOpen,
  isTimerDialogOpen,
}: SafetyModeBarProps & SheetControls) {
  const palette = useTelegraphPalette();
  const styles = useMemo(() => makeStyles(palette), [palette]);
  const [data, setData] = useState<SafetyModeResponse | null>(initialResponse);
  /** `help`: a call for help that failed, or that sent nothing new, named again where the bar around it is gone. */
  const [statusError, setStatusError] = useState<{ text: string; help: string | null } | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const generation = useRef(0);
  const active = useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; ++generation.current; };
  }, []);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    const r = await fetchSafetyMode(threadId);
    if (mine !== generation.current) return;
    // A failed read keeps whatever was last measured. See the header.
    if (r.ok) setData(r.data);
  }, [threadId]);

  useEffect(() => {
    if (initialResponse !== null) return;
    void load();
  }, [initialResponse, load, refreshKey]);

  const raised = isSafetyRaised(data?.mode);
  const deprioritize = deprioritizesEntertainment(data);
  // Told on CHANGE only. The callback is read through a ref so a screen that
  // passes an inline arrow is not re-told on every render — which would fight
  // a person who has deliberately re-opened what was put away.
  const onModeChangeRef = useRef(onModeChange);
  useEffect(() => {
    onModeChangeRef.current = onModeChange;
  });
  useEffect(() => {
    onModeChangeRef.current?.({ raised, deprioritizeEntertainment: deprioritize });
  }, [raised, deprioritize]);

  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; };
  }, []));
  const visible = useRef(raised);
  React.useLayoutEffect(() => { visible.current = raised; }, [raised]);
  const covered = useRef(sheetOpen);
  React.useLayoutEffect(() => { covered.current = sheetOpen; }, [sheetOpen]);
  const posting = useRef(false);
  const postStatus = useCallback(
    async (kind: 'check_in' | 'need_help') => {
      if (posting.current || !active.current) return;
      posting.current = true;
      setStatusBusy(true);
      setStatusError(null);
      const login = captureObservedOwnerSnapshot({ loginOnly: true });
      const account = currentAccountKey();
      try {
        let result: Awaited<ReturnType<typeof sendTypedMessage>>;
        try {
          result = await sendTypedMessage(threadId, 'SAFETY', {
            kind,
            label: kind === 'check_in' ? "I'm OK" : 'I need help',
          });
        } catch {
          result = { ok: false, error: 'unconfirmed', unconfirmed: true, message: STATUS_UNCONFIRMED };
        }
        if (login?.isCurrent() === false || currentAccountKey() !== account) {
          if (kind === 'need_help') tellHelpAfterLogin(account, result.ok || mayBeInChat(result));
          return;
        }
        if (result.ok) {
          if (active.current && initialResponse === null) void load();
          if (!result.data.idempotentReplay) return;
        }
        // An earlier press had arrived after all: nothing was sent now, which must not look like a second call.
        const arrived = result.ok ? alreadyThere(result.data.createdAt, kind === 'check_in' ? '"I\'m OK"' : '"I need help"') : null;
        const unconfirmed = result.ok || mayBeInChat(result);
        // The words of a lost connection say nothing about the status, so an uncertain one has its own.
        const message = arrived ?? (result.ok || unconfirmed ? STATUS_UNCONFIRMED : errorCopy(result.message, 'Your status was not sent.'));
        if (unconfirmed && active.current) onUnconfirmed?.();
        const failed = {
          text: message,
          help: kind !== 'need_help' ? null : arrived ? `Your request for help was already in the conversation. ${arrived}` : unconfirmed
            ? 'We could not confirm your request for help. Check the conversation to see whether it was sent.'
            : 'Your request for help was not sent.',
        };
        // A late failure must reach the sender without exposing the previous
        // thread's details in another conversation or offering an automatic retry.
        const here = active.current && focused.current;
        const inBar = here && visible.current;
        const byDialog = failed.help !== null && login !== null && (!inBar || covered.current || isTimerDialogOpen());
        if (byDialog) {
          showAlert('Request for help', here ? failed.help! : arrived
            ? 'Your request for help had already arrived in the earlier conversation, so nothing new was sent. Return there to send it once more.' : unconfirmed
            ? 'We could not confirm your request for help. Check the earlier conversation before sending it again.'
            : 'Your request for help was not sent. Return to the earlier conversation to try again.');
        }
        // Kept in its own conversation as well: on Android a later dialog replaces this one, read or not.
        if (inBar || (byDialog && active.current)) setStatusError(failed);
        if (inBar && !byDialog && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
      } finally {
        posting.current = false;
        if (active.current) setStatusBusy(false);
      }
    },
    [threadId, initialResponse, load, isTimerDialogOpen, onUnconfirmed],
  );

  const failureText = (text: string) => (
    <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.reason} testID="telegraph-safety-status-error">
      {text}
    </Text>
  );
  const waiting = safeReturnChecking ? (
    <View style={styles.waiting} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={palette.attentionText} />
      <Text style={styles.reason}>{SAFE_RETURN_CHECKING}</Text>
    </View>
  ) : null;
  const emergencyHelp = <Chip key="OFFICIAL_HELP" id="OFFICIAL_HELP" label="Emergency help" styles={styles} attention onPress={onEmergencyHelp} />;
  const safeReturn = <Chip key="ROUTE_OR_RETURN" id="ROUTE_OR_RETURN" label="Safe Return" styles={styles} disabled={safeReturnChecking} onPress={onSafeReturn} />;

  if (!data || !raised) {
    // A call for help that did not go out stays said after the bar goes, until it is dismissed.
    if (!statusError?.help) return waiting ? <View style={styles.wrap}>{waiting}</View> : null;
    return (
      <View style={styles.wrap}>
        {failureText(statusError.help)}
        <View style={styles.row}>
          {emergencyHelp}
          {safeReturn}
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={() => setStatusError(null)} style={({ pressed }) => [styles.chip, pressed && pressedLook]}>
            <Text style={styles.chipText}>Dismiss</Text>
          </Pressable>
        </View>
        {waiting}
      </View>
    );
  }

  const controls: React.ReactNode[] = [];
  for (const id of data.affordances.promoted) {
    switch (id) {
      case 'TRUSTED_CONTACT':
        controls.push(
          <Chip key={id} id={id} label="Trusted contacts" styles={styles} onPress={() => router.push(EMERGENCY_CONTACTS_ROUTE)} />,
        );
        break;
      case 'CURRENT_STATUS':
        controls.push(
          <Chip key={`${id}-ok`} id={`${id}-ok`} label="I'm OK" styles={styles} disabled={statusBusy} onPress={() => void postStatus('check_in')} />,
          <Chip key={`${id}-help`} id={`${id}-help`} label="I need help" styles={styles} attention disabled={statusBusy} onPress={() => void postStatus('need_help')} />,
        );
        break;
      case 'OFFICIAL_HELP':
        controls.push(emergencyHelp);
        break;
      case 'ROUTE_OR_RETURN':
        controls.push(safeReturn);
        break;
      case 'CALL':
        if (onCall) controls.push(<Chip key={id} id={id} label="Call" styles={styles} onPress={onCall} />);
        break;
      case 'BLOCK_OR_REPORT':
        if (onBlockOrReport) controls.push(<Chip key={id} id={id} label="Block or report" styles={styles} onPress={onBlockOrReport} />);
        break;
      case 'LOCATION_SCOPE':
        if (onLocationScope) controls.push(<Chip key={id} id={id} label="Share where you are" styles={styles} onPress={onLocationScope} />); // T106: opens the time-limited scope sheet
        break;
      default:
        // Unknown to this build: skipped, never guessed at.
        break;
    }
  }

  const who = data.raisedBy ? senderLabel?.(data.raisedBy) ?? null : null;
  const title =
    data.mode === 'SAFETY_EVENT'
      ? `${who ?? 'Someone'} asked for help`
      : who
        ? `Safety heads-up from ${who === 'You' ? 'you' : who}`
        : 'Safety heads-up';

  return (
    <View style={styles.wrap} testID="telegraph-safety-mode-bar" accessibilityRole="summary">
      <View style={styles.head}><ShieldAlert size={21} strokeWidth={2.3} color={palette.attentionText} /><Text style={styles.title}>{title}</Text></View>
      <Text style={styles.reason}>{data.reason}</Text>
      <View style={styles.row}>{controls}</View>
      {waiting}
      {statusError ? failureText(statusError.text) : null}
    </View>
  );
}

function Chip({
  id,
  label,
  onPress,
  styles,
  attention = false,
  disabled = false,
}: {
  id: string;
  label: string;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  attention?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      testID={`telegraph-safety-affordance-${id}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy: disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, attention ? styles.chipAttention : null, disabled && styles.chipOff, pressed && pressedLook]}
    >
      <Text style={[styles.chipText, attention ? styles.chipTextAttention : null]}>{label}</Text>
    </Pressable>
  );
}

function makeStyles(p: TelegraphPalette) {
  return StyleSheet.create({
    // §11.1: the attention colour is RESERVED for safety. This is safety.
    wrap: { marginHorizontal: 12, marginBottom: 8, borderRadius: 22, backgroundColor: p.attentionSoft, paddingHorizontal: 14, paddingVertical: 13, gap: 8 },
    head: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
    title: { ...say.name, fontSize: 18, lineHeight: 23, color: p.recvText, flex: 1 },
    reason: { ...say.body, fontSize: 14, lineHeight: 19, color: p.recvText },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
    chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 15, paddingVertical: 10, borderRadius: 22, backgroundColor: p.surfaceRaised },
    chipOff: { opacity: 0.55 },
    waiting: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    chipAttention: { backgroundColor: p.attention },
    chipText: { ...say.button, color: p.recvText },
    chipTextAttention: { color: p.attentionOn },
  });
}

export default SafetyModeBar;
