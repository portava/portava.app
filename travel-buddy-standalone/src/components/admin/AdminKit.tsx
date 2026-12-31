/**
 * The kit of the staff pages: dense, exact and quick to read, in the type and the colours of the app.
 *
 *   AdminPage        the frame: the app's own header, filters under it, at most 1100 wide; says to what is in it how wide it is
 *   AdminScroll      its body, for a page that is no FlatList (a list takes `adminLook.list`)
 *   AdminSection     a group under a strong heading, with a count and an action beside it
 *   AdminRecord      one thing to decide on: what it is, its state, its words, the facts beside them, what can be done
 *   AdminPanel       the same soft ground for a form or a group
 *   AdminRow(Head)   one thing in a table. On a phone the line becomes a bold row with its facts under it
 *   AdminFacts       names and values
 *   StatusWord(s)    a state in a word, with an icon and a colour. Never the colour alone
 *   AdminFilters     one of several views
 *   AdminFigures     counts in large print
 *   AdminNotice      what has to be known before anything is done here
 *   AdminLine        one such line inside a record
 *   AdminButton      an action; `danger` takes something away, `destroy` is the last step before it
 *   AdminConfirmBar  that last step, in the dark orange, with what it does beside it
 *   AdminSheet       details or a form over the page: from below on a phone, at the side on a desk
 *   AdminField, AdminSearch
 *   AdminLoading, AdminEmpty, AdminError, AdminNoAccess
 *
 * The states are the point. A list that failed to load is an ERROR with a retry (announced to screen readers), and only
 * a list that loaded with nothing in it is EMPTY: nobody may read "nothing to review" off a request without an answer.
 */
import React, { createContext, forwardRef, useContext, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions,
  type AccessibilityRole, type AccessibilityState, type AccessibilityValue, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertTriangle, ArrowUpRight, Ban, Check, CheckCheck, ChevronRight, Circle, CircleDot, Clock, CloudOff, Eye, Info, Inbox, Lock, Minus,
  RefreshCw, Search, X, type LucideIcon,
} from 'lucide-react-native';
import { AppHeader, type AppHeaderAction } from '../ui/AppHeader.tsx';
import { FormScrollView } from '../ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { DraftDismiss, Modal } from '../ui/Modal.tsx';
import { FieldInput, field } from '../ui/formKit.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx'; import { WebSwitchStyle, webSwitch } from '../ui/webSwitch.tsx';
import { spokenValue } from '../../lib/spokenValue.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar, color, maxTextScale, radius, space } from '../../theme/tokens.ts';

/** The width of a staff page on a desk, and from where on a row is a line of a table. */
export const ADMIN_WIDTH = 1100;
const TABLE_FROM = 760;
/** Lines of a table, on paper and on the soft ground. */
const LINE = '#DFE0E5';

/** Red words, 6.5:1 on paper and 5.9:1 on the soft ground; the green and the brown reach 5.9 and 5.6 on paper. */
const TONES = { good: '#1F6B4B', wait: '#8A5300', bad: '#B3261E', on: brand.ink, off: brand.secondary } as const;
export type AdminTone = keyof typeof TONES;
export const adminTone = (tone: AdminTone) => TONES[tone];
const MARKS: Record<AdminTone, LucideIcon> = { good: Check, wait: Clock, bad: AlertTriangle, on: CircleDot, off: Minus };

/** The states of all queues of the staff in one place, so that the same word looks the same on every page. */
const STATES: Record<string, { tone: AdminTone; icon?: LucideIcon }> = {
  open: { tone: 'wait', icon: Circle }, submitted: { tone: 'wait', icon: Circle }, pending: { tone: 'wait' }, queued: { tone: 'wait' }, requested: { tone: 'wait' }, needs_review: { tone: 'wait' }, review_required: { tone: 'wait' }, pending_artwork: { tone: 'wait' }, pending_creator_permission: { tone: 'wait' }, retryable_failed: { tone: 'wait' }, pending_review: { tone: 'wait' }, pending_moderation: { tone: 'wait' }, waitlist: { tone: 'wait' }, watch: { tone: 'wait', icon: Eye },
  reviewing: { tone: 'on', icon: Eye }, under_review: { tone: 'on', icon: Eye }, in_review: { tone: 'on', icon: Eye }, in_progress: { tone: 'on' }, processing: { tone: 'on' }, running: { tone: 'on' }, generating: { tone: 'on' }, confirmed: { tone: 'on', icon: Check }, scheduled: { tone: 'on' },
  approved: { tone: 'good' }, auto_approved: { tone: 'good' }, active: { tone: 'good' }, published: { tone: 'good' }, resolved: { tone: 'good', icon: CheckCheck }, completed: { tone: 'good', icon: CheckCheck }, succeeded: { tone: 'good' }, ready: { tone: 'good' }, actioned: { tone: 'good', icon: CheckCheck }, verified: { tone: 'good' }, live: { tone: 'good' }, normal: { tone: 'good' },
  rejected: { tone: 'bad', icon: X }, denied: { tone: 'bad', icon: X }, failed: { tone: 'bad' }, disputed: { tone: 'bad' }, suspended: { tone: 'bad', icon: Lock }, banned: { tone: 'bad', icon: Ban }, escalated: { tone: 'bad', icon: ArrowUpRight }, critical: { tone: 'bad' }, high: { tone: 'bad' }, revoked: { tone: 'bad', icon: X }, blocked: { tone: 'bad', icon: Ban },
  restricted: { tone: 'wait', icon: Lock }, limited: { tone: 'wait', icon: Lock }, medium: { tone: 'wait' }, low: { tone: 'off' },
};
export const stateLook = (state: string): { tone: AdminTone; icon: LucideIcon } => {
  const found = STATES[state] ?? (/^cancel|^dismiss|^closed|^removed|^archived|^draft|^expired|^paused|^hidden/.test(state) ? { tone: 'off' as const } : { tone: 'on' as const });
  return { tone: found.tone, icon: (found as { icon?: LucideIcon }).icon ?? MARKS[found.tone] };
};
/** A code of the server as words: "under_review" is "Under review". */
export const inWords = (code: string): string => { const words = code.replace(/_/g, ' ').replace(/\bai\b/gi, 'AI').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

/** The beginning of what somebody wrote, on one line: names a post or a report in a question or for a button. */
export const excerpt = (text: string, most = 60): string => { const all = Array.from(text.trim().replace(/\s+/g, ' ')); return all.length > most ? `${all.slice(0, most).join('').trimEnd()}…` : all.join(''); };

const Wide = createContext(false);
/** The state of a row stands under its title, and no longer beside it. */
const Stacked = createContext(false);
/** Is there room for the columns of a table? Known after the first layout; until then the page is as on a phone. */
export const useAdminWide = () => useContext(Wide);

/** What is drawn in a page body, a sheet or a panel stands in line with it; alone on a page it keeps its own distance from the edge. */
const Inside = createContext(false);

/** On the soft ground of a record, fields and quiet buttons are white: soft on soft is not seen. */
const OnSoft = createContext(false);

// ── Frame ───────────────────────────────────────────────────────────────────

export function AdminPage({ title, subtitle, onBack, actions, top, children, testID }: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  /** Beside the title, at most three. */
  actions?: AppHeaderAction[];
  /** What stays above the list while it moves: filters, a search box, a warning. */
  top?: React.ReactNode;
  children: React.ReactNode;
  testID?: string;
}) {
  const [wide, setWide] = useState(false);
  return (
    <View style={s.root} testID={testID} onLayout={({ nativeEvent }) => setWide(nativeEvent.layout.width >= TABLE_FROM)}>
      <Wide.Provider value={wide}>
        <View style={s.column}><AppHeader variant="detail" title={title} subtitle={subtitle} onBack={onBack} rightActions={actions} /></View>
        {top ? <View style={[s.column, s.top]}>{top}</View> : null}
        {children}
      </Wide.Provider>
    </View>
  );
}

/** The body of a page that is no list. It keeps the field in use above the keyboard, and gives the first tap to what was tapped. */
export function AdminScroll({ children, style, ...props }: React.ComponentProps<typeof FormScrollView>) {
  return <Inside.Provider value><FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets {...props} contentContainerStyle={[adminLook.list, style]}>{children}</FormScrollView></Inside.Provider>;
}

export function AdminSection({ title, count, note, right, children, style, testID }: {
  title: string; count?: number | string; note?: React.ReactNode; right?: React.ReactNode; children?: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  return (
    <View style={[s.section, style]} testID={testID}>
      <View style={s.sectionHead}>
        <Text accessibilityRole="header" style={s.sectionTitle}>{title}{count === undefined ? null : <Text style={s.sectionCount}>{`  ${count}`}</Text>}</Text>
        {right}
      </View>
      {note ? <Text style={adminLook.meta}>{note}</Text> : null}
      {children}
    </View>
  );
}

// ── States and facts ────────────────────────────────────────────────────────

/** `state`: a code of the server, which gives the colour and, without `label`, the word. `raw`: the words of the code in small letters, with the first one drawn large. */
export function StatusWord({ state, label, tone, icon, raw, testID, style }: { state?: string; label?: string; raw?: boolean; tone?: AdminTone; icon?: LucideIcon; testID?: string; style?: StyleProp<ViewStyle> }) {
  const look = stateLook(state ?? ''), ink = TONES[tone ?? look.tone], Icon = icon ?? (tone ? MARKS[tone] : look.icon);
  return (
    <View style={[s.status, style]}>
      <View style={s.statusIcon}><Icon size={15} color={ink} strokeWidth={2.8} /></View>
      <Text style={[s.statusText, raw && s.capital, { color: ink }]} testID={testID}>{raw ? state?.replace(/_/g, ' ') : label ?? inWords(state ?? '')}</Text>
    </View>
  );
}

/** Several states of one thing under each other, in line with the edge that the single one keeps to. */
export function StatusWords({ children }: { children: React.ReactNode }) {
  const wide = useAdminWide(), stacked = useContext(Stacked);
  return <View style={[s.states, (wide || stacked) && s.statesWide]}>{children}</View>;
}

export type AdminFact = readonly [name: string, value: React.ReactNode, tone?: AdminTone] | null | false | undefined | '';

/** Names and values, one under the other; in two columns where there is room. What is `null` or `false` is left out. */
export function AdminFacts({ facts, columns = false, selectable }: { facts: readonly AdminFact[]; columns?: boolean; selectable?: boolean }) {
  const wide = useAdminWide() && columns;
  return (
    <View style={wide ? s.factsWide : s.facts}>
      {facts.filter((fact): fact is Exclude<AdminFact, null | false | undefined | ''> => !!fact).map(([name, value, tone]) => (
        <View key={name} style={[s.fact, wide && s.factWide]}>
          <Text style={s.factName}>{name}</Text>
          {typeof value === 'string' || typeof value === 'number'
            ? <Text style={[s.factValue, tone && { color: TONES[tone] }]} selectable={selectable}>{value}</Text> : <View style={s.factHeld}>{value}</View>}
        </View>
      ))}
    </View>
  );
}

/** Counts in large print. The first one is the one the page is about. */
export function AdminFigures({ figures }: { figures: ReadonlyArray<{ label: string; value: string | number; /** What the number needs beside it. */ note?: string; tone?: 'ink' | 'alert' | 'plain'; testID?: string; /** Opens what is counted. */ onPress?: () => void }> }) {
  return (
    <View style={s.figures}>
      {figures.map(({ label, value, note, tone, testID, onPress }, i) => {
        const dark = tone === 'ink' || (tone === undefined && i === 0);
        const inside = (
          <>
            <Text style={[s.figureValue, String(value).length > 5 && s.figureLong, String(value).length > 7 && s.figureLonger, (dark || tone === 'alert') && s.onDark]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={maxTextScale.title} testID={testID}>{value}</Text>
            <Text style={[s.figureLabel, dark && s.figureLabelInk, tone === 'alert' && s.onDark]}>{label}{note ? `\n${note}` : ''}</Text>
          </>
        );
        const spoken = `${label}: ${value}${note ? `, ${note}` : ''}`, ground = [s.figure, String(value).length > 7 && s.figureRoom, dark && s.figureInk, tone === 'alert' && s.figureAlert];
        return onPress
          ? <Pressable key={label} accessibilityRole="button" accessibilityLabel={spoken} onPress={onPress} style={({ pressed }) => [ground, pressed && s.pressed]}>{inside}</Pressable>
          : <View key={label} accessible accessibilityLabel={spoken} style={ground}>{inside}</View>;
      })}
    </View>
  );
}

/** Counts beside each other as bars, the longest first as the server sends them. The number stands beside its bar. */
export function AdminBars({ rows, max }: { rows: ReadonlyArray<{ label: string; value: number; /** Instead of the bare number. */ words?: string }>; max?: number }) {
  const most = Math.max(1, max ?? Math.max(...rows.map((row) => row.value)));
  return (
    <View style={s.bars}>
      {rows.map(({ label, value, words }) => (
        <View key={label} accessible accessibilityLabel={`${label}: ${words ?? value}`} style={s.bar}>
          <View style={s.barWords}>
            <Text style={s.barName}>{label}</Text>
            <Text style={s.barValue}>{words ?? value}</Text>
          </View>
          <View style={s.barTrack}><View style={[s.barFill, { width: `${Math.max(value > 0 ? 2 : 0, Math.round((value / most) * 100))}%` }]} /></View>
        </View>
      ))}
    </View>
  );
}

// ── Records and rows ────────────────────────────────────────────────────────

/** The soft ground of a record, for a form or a group of facts of its own. */
export function AdminPanel({ children, style, testID, urgent }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string; urgent?: boolean }) {
  return <OnSoft.Provider value><Inside.Provider value><View style={[adminLook.card, urgent && s.urgent, style]} testID={testID}>{children}</View></Inside.Provider></OnSoft.Provider>;
}

/**
 * One thing to decide on. On a desk the facts and the actions stand in a column of their own beside the words, so that
 * the eye finds them in the same place on every record.
 */
export function AdminRecord({ title, status, meta, children, decision, side, actions, urgent, testID, style }: {
  title: React.ReactNode;
  status?: React.ReactNode;
  /** One quiet line under the title: who, when. */
  meta?: React.ReactNode;
  children?: React.ReactNode;
  /** The form and the buttons of a decision that belong under the words. On a phone they come after the facts: nobody decides before it stands there which person, place or payment it is about. */
  decision?: React.ReactNode;
  /** Facts. Under the words on a phone, beside them on a desk. */
  side?: React.ReactNode;
  actions?: React.ReactNode;
  /** Somebody may be waiting for help: the record says so at its edge as well. */
  urgent?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const wide = useAdminWide();
  return (
    <AdminPanel urgent={urgent} testID={testID} style={[wide && (side || actions) ? s.recordWide : null, style]}>
      <View style={wide && (side || actions) ? s.recordMain : s.recordWords}>
        <View style={s.recordHead}>
          {typeof title === 'string' ? <Text accessibilityRole="header" style={s.recordTitle}>{title}</Text> : title}
          {status}
        </View>
        {meta ? <Text style={adminLook.meta}>{meta}</Text> : null}
        {children}
        {wide ? decision : null}
      </View>
      {side || actions || (decision && !wide) ? (
        <View style={wide ? s.recordSide : s.recordWords}>
          {side}
          {wide ? null : decision}
          {actions}
        </View>
      ) : null}
    </AdminPanel>
  );
}

/** Buttons beside each other, in a new line where they do not fit. */
export function AdminActions({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[adminLook.actions, style]}>{children}</View>;
}

export interface AdminCell { label: string; value: React.ReactNode; /** How much of the line it takes on a desk. */ share?: number; /** Numbers end at the right edge of their column. */ end?: boolean; tone?: AdminTone; strong?: boolean }

/** The names of the columns. Only where the rows are lines of a table. */
export function AdminRowHead({ title, cells, status, opens }: { title: string; cells: ReadonlyArray<Pick<AdminCell, 'label' | 'share' | 'end'>>; status?: string; opens?: boolean }) {
  if (!useAdminWide()) return null;
  return (
    <View style={s.tableHead}>
      <Text style={[s.columnName, s.rowName]}>{title}</Text>
      {cells.map(({ label, share = 1, end }) => <Text key={label} style={[s.columnName, { flex: share }, end && s.end]}>{label}</Text>)}
      {status ? <Text style={[s.columnName, s.rowStatus]}>{status}</Text> : null}
      {opens ? <View style={s.rowChevron} /> : null}
    </View>
  );
}

const plainValue = (value: React.ReactNode): value is string | number => typeof value === 'string' || typeof value === 'number';

/** One line of a table, and a bold row on a phone. With `onPress` all of it is one button, and it says its facts. */
export function AdminRow({ title, sub, lead, status, cells = [], onPress, right, children, accessibilityLabel, accessibilityValue, accessibilityHint, accessibilityRole = 'button', accessibilityState, disabled, testID }: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  /** An icon or a small picture before the title. */
  lead?: React.ReactNode;
  status?: React.ReactNode;
  cells?: readonly AdminCell[];
  onPress?: () => void;
  /** A switch or a button at the end, which is no part of the row's own button. */
  right?: React.ReactNode;
  /** Under the line: notes, buttons. */
  children?: React.ReactNode;
  accessibilityLabel?: string;
  accessibilityValue?: AccessibilityValue;
  accessibilityHint?: string;
  accessibilityRole?: AccessibilityRole;
  accessibilityState?: AccessibilityState;
  disabled?: boolean;
  testID?: string;
}) {
  // With very large letters, on a very small phone or beside a picture a title and its state do not fit beside each other: words would break in the middle.
  const wide = useAdminWide(), { width, fontScale } = useWindowDimensions(), tall = fontScale > 1.4 || width < (lead ? 430 : 360);
  // A row with a name of its own hides its words from a screen reader. What the name does not say follows it as the value.
  const said = (words: React.ReactNode) => !plainValue(words) || !!accessibilityLabel?.includes(String(words));
  const unsaid = [said(title) ? null : title, said(sub) ? null : sub, ...cells.map(({ label, value }) => (said(value) ? null : `${label}: ${value}`))].filter(Boolean).join(', ');
  const name = (
    <View style={wide ? s.rowName : tall ? s.rowNameTall : s.rowWords}>
      {typeof title === 'string' ? <Text style={s.rowTitle}>{title}</Text> : title}
      {plainValue(sub) ? <Text style={adminLook.meta}>{sub}</Text> : sub}
    </View>
  );
  const line = wide ? (
    <>
      {lead}
      {name}
      {cells.map(({ label, value, share = 1, end, tone, strong }) => (
        <View key={label} style={[{ flex: share }, s.cell, end && s.cellEnd]}>
          {plainValue(value) ? <Text style={[s.cellText, end && s.end, strong && s.cellStrong, tone && { color: TONES[tone] }]}>{value}</Text> : value}
        </View>
      ))}
      {status ? <View style={s.rowStatus}>{status}</View> : null}
      {onPress ? <View style={s.rowChevron}><ChevronRight size={18} color={brand.secondary} strokeWidth={2.3} /></View> : null}
    </>
  ) : (
    <>
      {lead ? <View style={sub || cells.length ? s.rowLead : null}>{lead}</View> : null}
      <View style={s.rowWords}>
        <Stacked.Provider value={tall}><View style={tall ? s.rowTopTall : s.rowTop}>{name}{status}</View></Stacked.Provider>
        {cells.length ? (
          <View style={s.pairs}>
            {cells.map(({ label, value, tone, strong }) => (
              <View key={label} style={s.pair}>
                <Text style={s.pairName}>{label}</Text>
                {plainValue(value) ? <Text style={[s.pairValue, strong && s.cellStrong, tone && { color: TONES[tone] }]}>{value}</Text> : value}
              </View>
            ))}
          </View>
        ) : null}
      </View>
      {onPress ? <ChevronRight size={20} color={brand.secondary} strokeWidth={2.3} /> : null}
    </>
  );
  const press = { onPress, disabled, testID, accessibilityHint, accessibilityState, style: ({ pressed }: { pressed: boolean }) => [s.row, right ? s.rowBeside : null, pressed && s.rowPressed] };
  // Without a name of its own its words are read, and an empty value would silence them on Android.
  const body = onPress ? (accessibilityLabel === undefined
    ? <Pressable {...press} accessibilityRole={accessibilityRole}>{line}</Pressable>
    : <Pressable {...press} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel} accessibilityValue={accessibilityValue ?? spokenValue(unsaid)}>{line}</Pressable>
  ) : <View style={[s.row, right ? s.rowBeside : null]} testID={testID}>{line}</View>;
  return (
    <View style={s.rowBox}>
      {right ? <View style={s.rowPair}>{body}{right}</View> : body}
      {children ? <View style={s.rowUnder}>{children}</View> : null}
    </View>
  );
}

// ── Choices and actions ─────────────────────────────────────────────────────

/** A browser does not read `accessibilityState`: there the choice is said in its own words, which differ by role. */
const chosenOnWeb = (role: 'button' | 'link' | 'tab' | 'radio' | 'checkbox', on: boolean) => role === 'tab' ? { 'aria-selected': on } : role === 'radio' || role === 'checkbox' ? { 'aria-checked': on } : { 'aria-pressed': on };

export interface AdminChoice<K extends string> { key: K; label: string; count?: number; testID?: string; disabled?: boolean }

/** One of several views, or one of several values. On a phone the row moves sideways, on a desk it breaks into lines. */
export function AdminFilters<K extends string>({ choices, value, onChange, role = 'button', label, wrap, disabled }: {
  choices: ReadonlyArray<AdminChoice<K>>; value: K | undefined; onChange: (key: K) => void;
  role?: 'button' | 'tab' | 'radio';
  /** What is chosen here, for a second row of choices on one page. */
  label?: string;
  /** Lines instead of a sideways list on a phone too, inside a form. */
  wrap?: boolean;
  disabled?: boolean;
}) {
  const lines = useAdminWide() || wrap, soft = useContext(OnSoft);
  const chips = choices.map(({ key, label: words, count, testID, disabled: off }) => {
    const on = key === value;
    return (
      <Pressable
        key={key} testID={testID} disabled={disabled || off} onPress={() => onChange(key)} hitSlop={{ top: 3, bottom: 3 }}
        accessibilityRole={role} accessibilityLabel={count === undefined ? words : `${words}, ${count}`} accessibilityState={{ selected: on, disabled: !!(disabled || off), ...(role === 'radio' ? { checked: on } : {}) }} {...chosenOnWeb(role, on)}
        style={({ pressed }) => [s.chip, lines && s.chipInLines, soft && s.onSoft, on && s.chipOn, (disabled || off) && s.off, pressed && s.pressed]}
      >
        <Text style={[s.chipText, on && s.onDark]}>{words}{count === undefined ? null : <Text style={on ? s.chipCountOn : s.chipCount}>{`  ${count}`}</Text>}</Text>
      </Pressable>
    );
  });
  const group = role === 'tab' ? 'tablist' as const : role === 'radio' ? 'radiogroup' as const : undefined;
  return (
    <View style={s.filters}>
      {label ? <Text style={s.filterLabel}>{label}</Text> : null}
      {lines ? <View style={s.chips} accessibilityRole={group}>{chips}</View> : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.chipLane} contentContainerStyle={s.chipRow} accessibilityRole={group}>{chips}</ScrollView>
      )}
    </View>
  );
}

/** `paper` and `clear`: on the dark orange of a confirm bar. `neutral` beside others, `primary` the usual next step, `main` the one thing to do, `danger` takes something away, `destroy` does it now. */
export type AdminButtonTone = 'paper' | 'clear' | 'neutral' | 'primary' | 'main' | 'danger' | 'destroy';

export function AdminButton({
  label, onPress, tone = 'neutral', disabled, busy, icon: Icon, testID, role = 'button', selected, accessibilityLabel, accessibilityHint, large, style, dismiss,
}: {
  label: string; onPress: () => void; tone?: AdminButtonTone; disabled?: boolean;
  /** At work: the spinner takes the place of the icon, and the button keeps its name. `disabled` switches it off. */
  busy?: boolean;
  icon?: LucideIcon; testID?: string; role?: 'button' | 'link' | 'radio' | 'checkbox';
  /** One of several to choose from; `tone` only paints it. */
  selected?: boolean;
  accessibilityLabel?: string; accessibilityHint?: string;
  /** Across a form or a sheet. */
  large?: boolean; style?: StyleProp<ViewStyle>;
  /** Closes a sheet, which asks first about what was typed in it. */
  dismiss?: boolean;
}) {
  const ink = tone === 'primary' || tone === 'destroy' || tone === 'clear' ? brand.paper : tone === 'danger' || tone === 'paper' ? brand.strong : brand.ink;
  const Press = dismiss ? DraftDismiss : Pressable, soft = useContext(OnSoft);
  return (
    <Press
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole={role} accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, selected, ...(busy === undefined ? {} : { busy }) }} aria-busy={busy} {...(selected === undefined ? null : chosenOnWeb(role, selected))}
      style={({ pressed }) => [s.button, large && s.buttonLarge, s[tone], soft && tone === 'neutral' && s.onSoft, (disabled && !busy) && s.off, pressed && s.pressed, style]}
    >
      {busy ? <ActivityIndicator size="small" color={ink} /> : Icon ? <View style={s.statusIcon}><Icon size={large ? 19 : 17} color={ink} strokeWidth={2.4} /></View> : null}
      <Text style={[s.buttonText, large && s.buttonTextLarge, { color: ink }]}>{label}</Text>
    </Press>
  );
}

/** The last step before something that cannot be taken back: what it does in words, and the button that does it. */
export function AdminConfirmBar({ children, actions, testID }: { children: React.ReactNode; actions: React.ReactNode; testID?: string }) {
  return (
    <View style={s.confirm} testID={testID}>
      <View style={s.confirmWords}>
        <AlertTriangle size={20} color={brand.paper} strokeWidth={2.4} />
        <Text style={s.confirmText}>{children}</Text>
      </View>
      <View style={adminLook.actions}>{actions}</View>
    </View>
  );
}

/** What has to be known here. `alert` is read out as soon as it appears. */
export function AdminNotice({ children, tone = 'info', title, alert, action, testID, polite, icon }: {
  children?: React.ReactNode; tone?: 'info' | 'warn' | 'bad' | 'good' | 'stop'; title?: string; alert?: boolean; polite?: boolean; action?: React.ReactNode; testID?: string; icon?: LucideIcon;
}) {
  const Icon = icon ?? ({ info: Info, warn: AlertTriangle, bad: AlertTriangle, good: Check, stop: Ban } as const)[tone];
  const ink = tone === 'stop' ? brand.paper : tone === 'bad' ? TONES.bad : tone === 'good' ? TONES.good : brand.ink;
  return (
    <View style={[s.notice, tone === 'warn' && s.noticeWarn, tone === 'bad' && s.noticeBad, tone === 'stop' && s.noticeStop]} testID={testID}
      accessibilityRole={alert ? 'alert' : undefined} accessibilityLiveRegion={alert ? 'assertive' : polite ? 'polite' : undefined}>
      <View style={s.noticeIcon}><Icon size={19} color={ink} strokeWidth={2.4} /></View>
      <View style={s.noticeWords}>
        {title ? <Text style={[s.noticeTitle, { color: ink }]}>{title}</Text> : null}
        {children ? (typeof children === 'string' || Array.isArray(children) && children.every(plainValue) ? <Text style={[s.noticeText, { color: ink }]}>{children}</Text> : children) : null}
        {action}
      </View>
    </View>
  );
}

/** Under a list: its next page is on the way, or did not arrive. What was read stays above it, and nothing is asked for again by itself. The button is not switched off while it works: in a browser that takes the keyboard's place away. */
export function AdminMore({ what, loading, failed, onRetry }: { what: string; loading: boolean; failed: boolean; onRetry: () => void }) {
  if (failed) return (
    <AdminNotice tone="warn" polite testID="admin-more-failed" action={<AdminButton icon={RefreshCw} label="Try again" accessibilityLabel={`Try again. Load more ${what}`} busy={loading} onPress={() => { if (!loading) onRetry(); }} />}>
      {`More ${what} could not be loaded. The ones above stay as they were read.`}
    </AdminNotice>
  );
  return loading ? <ActivityIndicator accessible accessibilityLabel={`Loading more ${what}`} color={brand.ink} style={{ margin: space.md }} /> : null;
}

/** One line that must not be passed over: something to do, something done, something that went wrong. */
export function AdminLine({ children, tone = 'todo', alert, testID }: { children: React.ReactNode; tone?: 'todo' | 'done' | 'bad'; alert?: boolean; testID?: string }) {
  const Icon = tone === 'done' ? Check : AlertTriangle, ink = tone === 'done' ? TONES.good : tone === 'bad' ? TONES.bad : brand.strong;
  return (
    <View style={s.line}>
      <View style={s.lineIcon}><Icon size={17} color={ink} strokeWidth={2.5} /></View>
      <Text style={[s.lineText, tone === 'bad' && { color: ink }]} accessibilityRole={alert ? 'alert' : undefined} testID={testID}>{children}</Text>
    </View>
  );
}

// ── Sheets ──────────────────────────────────────────────────────────────────

/**
 * Details or a form over the page: from below on a phone, a column at the right edge on a desk, where the list stays in
 * sight. `foot` stays in reach under what scrolls. `over`: a second form that has to lie in this window (an iPhone does
 * not bring up a second sheet beside an open one).
 */
export function AdminSheet({ visible, title, subtitle, onClose, closeLabel = 'Close', children, foot, over, dirty, onShow, testID }: {
  visible: boolean; title: string; subtitle?: string; onClose: () => void; closeLabel?: string; children: React.ReactNode; foot?: React.ReactNode; over?: React.ReactNode;
  /** See Modal: whether something typed or chosen would be lost, where the sheet knows it better than its fields. */
  dirty?: boolean; onShow?: () => void; testID?: string;
}) {
  const insets = useSafeAreaInsets(), desk = useWindowDimensions().width >= TABLE_FROM;
  return (
    <Modal visible={visible} transparent animationType={desk ? 'fade' : 'slide'} onRequestClose={onClose} dirty={dirty} onShow={onShow}>
      <KeyboardSafeScrollView>
        <View style={[s.sheetRoom, desk && s.sheetRoomDesk]}>
          <DraftDismiss accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
          <View style={[s.sheet, desk && s.sheetDesk, { paddingBottom: Math.max(insets.bottom, space.lg) }]} testID={testID}>
            <View style={s.sheetHead}>
              <View style={s.sheetWords}>
                <Text accessibilityRole="header" style={s.sheetTitle} maxFontSizeMultiplier={maxTextScale.title}>{title}</Text>
                {subtitle ? <Text style={adminLook.meta}>{subtitle}</Text> : null}
              </View>
              <DraftDismiss accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} hitSlop={8} style={({ pressed }) => [s.sheetClose, pressed && s.pressed]}>
                <X size={21} color={brand.ink} strokeWidth={2.3} />
              </DraftDismiss>
            </View>
            <FormScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={s.sheetBody} contentContainerStyle={s.sheetInside}><Inside.Provider value>{children}</Inside.Provider></FormScrollView>
            {foot ? <View style={s.sheetFoot}>{foot}</View> : null}
          </View>
        </View>
      </KeyboardSafeScrollView>
      {over}
    </Modal>
  );
}

// ── Fields ──────────────────────────────────────────────────────────────────

/** A field under its name. `accessibilityLabel` where the spoken name says more than the written one. */
export const AdminField = forwardRef<TextInput, TextInputProps & {
  label: string; hint?: string; error?: string | null; draft?: boolean;
  /** With `draft`: what is stored, for a field that can come up with something typed before already in it (see DraftInput). */
  saved?: string; box?: StyleProp<ViewStyle>;
}>(function AdminField({ label, hint, error, draft, saved, box, accessibilityLabel, style, ...props }, ref) {
  const soft = useContext(OnSoft), stored = draft && saved !== undefined ? { saved } : null;
  return (
    <View style={[s.field, box]}>
      <Text style={field.label}>{label}</Text>
      <FieldInput {...props} {...stored} ref={ref} draft={draft} wrong={!!error} accessibilityLabel={accessibilityLabel ?? label} style={[soft && s.onSoft, style]} />
      {hint ? <Text style={field.hint}>{hint}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={field.error}>{error}</Text> : null}
    </View>
  );
});

/** Looks something up. The cross empties it. */
export function AdminSearch({ value, onChangeText, label, placeholder, onClear, onSubmit, testID, style }: {
  value: string; onChangeText: (value: string) => void; label: string; placeholder: string; onClear?: () => void; onSubmit?: () => void; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  const [on, setOn] = useState(false), soft = useContext(OnSoft);
  return (
    <View style={[s.search, style]}>
      <TextInput
        value={value} onChangeText={onChangeText} accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={brand.secondary} testID={testID}
        onFocus={() => setOn(true)} onBlur={() => setOn(false)} style={[field.box, field.typed, s.searchInput, value.length > 0 && s.searchFilled, soft && s.onSoft, on && field.on]}
        autoCapitalize="none" autoCorrect={false} returnKeyType="search" onSubmitEditing={onSubmit}
      />
      <View style={s.searchIcon} pointerEvents="none"><Search size={20} color={brand.ink} strokeWidth={2.3} /></View>
      {value.length > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={onClear ?? (() => onChangeText(''))} hitSlop={8} style={({ pressed }) => [field.clear, s.searchClear, pressed && s.pressed]}>
          <X size={16} color={brand.ink} strokeWidth={2.5} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** The colours of a switch, the same as in the settings: orange is on. */
export const switchLook = {
  trackColor: { true: brand.orange, false: '#8C8C95' }, ios_backgroundColor: '#8C8C95', thumbColor: '#FFFFFF', ...(Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : {}),
};

/** One switch with its name before it. `stops`: on means that something is shut, in the dark orange. */
export function AdminSwitch({ label, hint, value, onValueChange, disabled, testID, stops }: { stops?: boolean; label: string; hint?: string; value: boolean; onValueChange: (value: boolean) => void; disabled?: boolean; testID?: string }) {
  return (
    <View style={s.switchRow}><WebSwitchStyle />
      <View style={s.switchWords}>
        <Text style={adminLook.bodyStrong}>{label}</Text>
        {hint ? <Text style={adminLook.meta}>{hint}</Text> : null}
      </View>
      <Switch accessibilityLabel={label} accessibilityState={{ checked: value, disabled: !!disabled }} value={value} onValueChange={onValueChange} disabled={disabled} testID={testID} {...switchLook} {...webSwitch} {...(stops ? { trackColor: { ...switchLook.trackColor, true: brand.strong } } : null)} />
    </View>
  );
}

// ── Loading, nothing, failed, not allowed ───────────────────────────────────

/** Rows in the shape of what is on its way. */
export function AdminLoading({ testID, label = 'Loading', rows = 4 }: { testID?: string; label?: string; rows?: number }) {
  const inside = useContext(Inside);
  return (
    <View testID={testID} accessible accessibilityLabel={label} accessibilityState={{ busy: true }} style={[adminLook.list, inside && s.flush]}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={adminLook.card}>
          <ShimmerBox width={`${[46, 62, 38, 54][i % 4] as 46}%`} height={20} borderRadius={8} />
          <ShimmerBox width={`${[82, 70, 90, 64][i % 4] as 82}%`} height={13} borderRadius={6} />
          <ShimmerBox width={`${[56, 44, 60, 38][i % 4] as 56}%`} height={13} borderRadius={6} />
        </View>
      ))}
    </View>
  );
}

/** Before anything is drawn: whether this account may be here at all. */
export function AdminChecking() {
  const insets = useSafeAreaInsets();
  return <View style={[s.root, { paddingTop: insets.top + 72 }]}><AdminLoading label="Checking admin access" rows={3} /></View>;
}

function State({ icon: Icon, ink, title, message, children, testID, alert, inList }: { icon: LucideIcon; ink: string; title?: string; message?: string; children?: React.ReactNode; testID?: string; alert?: boolean; inList?: boolean }) {
  const inside = useContext(Inside);
  return (
    <View style={[s.state, (inside || inList) && s.flush]} testID={testID} accessibilityRole={alert ? 'alert' : undefined} accessibilityLiveRegion={alert ? 'assertive' : undefined}>
      <Icon size={34} color={ink} strokeWidth={2.1} />
      {title ? <Text style={s.stateTitle}>{title}</Text> : null}
      {message ? <Text style={s.stateText}>{message}</Text> : null}
      {children}
    </View>
  );
}

export function AdminError({ message, title = 'This could not be loaded', onRetry, retryLabel = 'Try again', testID, retryTestID, inList }: {
  /** `inList`: it takes the place of the rows of a FlatList. */
  inList?: boolean; message?: string; title?: string; onRetry?: () => void; retryLabel?: string; testID?: string; retryTestID?: string;
}) {
  return (
    <State icon={CloudOff} ink={TONES.bad} title={title} message={message} testID={testID} inList={inList} alert>
      {onRetry ? <AdminButton label={retryLabel} icon={RefreshCw} tone="primary" onPress={onRetry} testID={retryTestID} style={s.stateButton} /> : null}
    </State>
  );
}

/** The list was read, and there is nothing in it. */
export function AdminEmpty({ message, detail, testID, icon = Inbox, children, inList }: { inList?: boolean; message: string; detail?: string; testID?: string; icon?: LucideIcon; children?: React.ReactNode }) {
  return <State icon={icon} ink={brand.ink} title={message} message={detail} testID={testID} inList={inList}>{children}</State>;
}

/** The server refused, or the feature is off here. A whole page says so, with a way back. */
export function AdminNoAccess({ title, message, onBack, testID, children }: { title: string; message?: string; onBack?: () => void; testID?: string; children?: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.root, s.closed, { paddingTop: insets.top }]} testID={testID}>
      <State icon={Lock} ink={brand.ink} title={title} message={message}>
        {onBack ? <AdminButton label="Go back" tone="primary" onPress={onBack} style={s.stateButton} /> : null}
        {children}
      </State>
    </View>
  );
}

// ── Look ────────────────────────────────────────────────────────────────────

const pageWidth: ViewStyle = { width: '100%', maxWidth: ADMIN_WIDTH, alignSelf: 'center' };
/** Numbers under each other, and codes, in figures of one width. */
export const figures: TextStyle = { fontVariant: ['tabular-nums'] };

export const adminLook = StyleSheet.create({
  /** `contentContainerStyle` of the list of a page. */
  list: { ...pageWidth, paddingHorizontal: 20, paddingTop: space.sm, paddingBottom: 64, gap: space.md },
  /** The same for lines of a table, which have no room between them. */
  table: { ...pageWidth, paddingHorizontal: 20, paddingTop: space.xs, paddingBottom: 64 },
  card: { backgroundColor: brand.soft, borderRadius: corner.tile, paddingHorizontal: 18, paddingVertical: 18, gap: 10 },
  title: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  meta: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary, fontVariant: ['tabular-nums'] },
  code: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: brand.secondary, fontVariant: ['tabular-nums'] },
  label: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.15, color: brand.ink, marginTop: space.xs },
  error: { fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: -0.1, color: TONES.bad },
  good: { fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: -0.1, color: TONES.good },
  strong: { fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: -0.1, color: brand.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  /** Two or three fields beside each other where there is room. */
  fields: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.md, rowGap: space.lg },
  fieldHalf: { flexGrow: 1, flexShrink: 1, flexBasis: 230 },
});

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  column: pageWidth,
  top: { paddingHorizontal: 20, paddingBottom: space.md, gap: space.md },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  off: { opacity: 0.45 },
  onDark: { color: brand.paper },
  onSoft: { backgroundColor: brand.paper },

  section: { gap: space.md, marginTop: space.md },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md, rowGap: space.sm },
  sectionTitle: { ...voice.card, flexShrink: 1, color: brand.ink },
  sectionCount: { fontWeight: '700', color: brand.secondary, fontVariant: ['tabular-nums'] },

  status: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  states: { flexShrink: 1, alignItems: 'flex-end', gap: 2 },
  statesWide: { alignItems: 'flex-start' },
  statusIcon: { flexShrink: 0 },
  statusText: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.15 },

  capital: { textTransform: 'capitalize' },

  facts: { gap: space.sm },
  factsWide: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space.md },
  fact: { gap: 1 },
  factWide: { width: '50%', paddingRight: space.lg },
  factName: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.05, color: brand.secondary },
  factValue: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, fontVariant: ['tabular-nums'] },
  factHeld: { alignItems: 'flex-start', paddingTop: 1 },

  figures: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  figure: { flexGrow: 1, flexShrink: 1, flexBasis: 130, minHeight: 104, justifyContent: 'space-between', gap: space.sm, borderRadius: corner.ticket, backgroundColor: brand.soft, padding: space.lg },
  figureRoom: { flexBasis: 160 },
  figureInk: { backgroundColor: brand.ink },
  figureAlert: { backgroundColor: brand.strong },
  figureValue: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  /** Beside another one on a phone a long number has 130 points. */
  figureLong: { fontSize: 27, lineHeight: 36, letterSpacing: -1 },
  figureLonger: { fontSize: 20, lineHeight: 28, letterSpacing: -0.6 },
  figureLabel: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  figureLabelInk: { color: brand.onInk },

  bars: { gap: 14 },
  bar: { gap: 6 },
  barWords: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md },
  barName: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  barValue: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, color: brand.ink, fontVariant: ['tabular-nums'] },
  barTrack: { height: 10, borderRadius: 5, backgroundColor: '#E2E3E8', overflow: 'hidden' },
  barFill: { height: 10, borderRadius: 5, backgroundColor: brand.ink },

  urgent: { borderLeftWidth: 6, borderLeftColor: brand.strong },
  recordWide: { flexDirection: 'row', gap: space.xl },
  recordMain: { flex: 1, minWidth: 0, gap: 10 },
  recordSide: { width: 300, gap: space.md },
  recordWords: { gap: 10 },
  recordHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md, rowGap: 2 },
  /** The name of a table and its column is one word: a browser breaks it only when it is told to, a phone does by itself. */
  recordTitle: { flexShrink: 1, fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink, ...(Platform.OS === 'web' ? { overflowWrap: 'anywhere' } as object : null) },

  tableHead: { flexDirection: 'row', alignItems: 'flex-end', gap: space.lg, paddingBottom: space.sm, borderBottomWidth: 2, borderBottomColor: brand.ink },
  columnName: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.05, color: brand.secondary },
  end: { textAlign: 'right' },
  rowBox: { borderBottomWidth: 1, borderBottomColor: LINE },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 60, paddingVertical: 14 },
  rowBeside: { flex: 1, minWidth: 0 },
  rowPair: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  rowPressed: { backgroundColor: brand.soft },
  rowName: { flex: 2.2, minWidth: 0, gap: 1 },
  rowWords: { flex: 1, minWidth: 0, gap: 6 },
  rowTopTall: { alignItems: 'flex-start', gap: 6 },
  rowNameTall: { alignSelf: 'stretch', gap: 6 },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  rowTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  rowStatus: { width: 140 },
  rowLead: { alignSelf: 'flex-start' },
  rowChevron: { width: 18 },
  rowUnder: { paddingBottom: 14, gap: 10 },
  cell: { minWidth: 0 },
  cellEnd: { alignItems: 'flex-end' },
  cellText: { fontSize: 15, lineHeight: 20, fontWeight: '500', letterSpacing: -0.15, color: brand.ink, fontVariant: ['tabular-nums'] },
  cellStrong: { fontWeight: '800' },
  pairs: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg, rowGap: 4 },
  pair: { flexDirection: 'row', alignItems: 'baseline', flexShrink: 1, gap: 6 },
  pairName: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  pairValue: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.1, color: brand.ink, fontVariant: ['tabular-nums'] },

  filters: { gap: 6 },
  filterLabel: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.15, color: brand.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chipLane: { flexGrow: 0, flexShrink: 0, marginHorizontal: -20 },
  chipRow: { paddingHorizontal: 20, gap: space.sm },
  chip: { minHeight: 44, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.soft, paddingHorizontal: 17, paddingVertical: space.sm },
  chipInLines: { maxWidth: '100%' },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  chipCount: { color: brand.secondary, fontVariant: ['tabular-nums'] },
  chipCountOn: { color: brand.onInk, fontVariant: ['tabular-nums'] },

  button: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44, borderRadius: radius.pill, paddingHorizontal: 18, paddingVertical: space.sm },
  buttonLarge: { minHeight: 54, paddingHorizontal: space.xl, paddingVertical: space.md },
  paper: { backgroundColor: brand.paper },
  clear: { borderWidth: 1.5, borderColor: brand.paper },
  neutral: { backgroundColor: color.haze },
  primary: { backgroundColor: brand.ink },
  main: { backgroundColor: brand.orange },
  danger: { backgroundColor: brand.tint },
  destroy: { backgroundColor: brand.strong },
  buttonText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, textAlign: 'center' },
  buttonTextLarge: { ...voice.button },

  confirm: { borderRadius: corner.ticket, backgroundColor: brand.strong, padding: space.lg, gap: space.md },
  confirmWords: { flexDirection: 'row', gap: space.md },
  confirmText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },

  notice: { flexDirection: 'row', gap: space.md, borderRadius: 20, backgroundColor: brand.soft, paddingHorizontal: space.lg, paddingVertical: 14 },
  noticeWarn: { backgroundColor: brand.tint },
  noticeBad: { backgroundColor: '#FCEEED' },
  noticeStop: { backgroundColor: brand.strong },
  noticeIcon: { paddingTop: 1 },
  noticeWords: { flex: 1, minWidth: 0, gap: 6, alignItems: 'flex-start' },
  noticeTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35 },
  noticeText: { fontSize: 15, lineHeight: 21, fontWeight: '500', letterSpacing: -0.15 },

  line: { flexDirection: 'row', gap: 9 },
  lineIcon: { paddingTop: 2 },
  lineText: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },

  sheetRoom: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(20,20,22,0.56)' },
  sheetRoomDesk: { justifyContent: 'flex-start', alignItems: 'flex-end' },
  sheet: { width: '100%', maxHeight: '88%', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingTop: 22 },
  sheetDesk: { width: 560, height: '100%', maxHeight: '100%', borderTopRightRadius: 0, borderBottomLeftRadius: corner.card },
  sheetHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: 22, paddingBottom: space.md },
  sheetWords: { flex: 1, minWidth: 0, gap: 2, minHeight: avatar.s44, justifyContent: 'center' },
  sheetTitle: { ...voice.section, fontSize: 25, lineHeight: 29, color: brand.ink },
  sheetClose: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  sheetBody: { flexGrow: 0, flexShrink: 1 },
  sheetInside: { paddingHorizontal: 22, paddingBottom: space.lg, gap: space.lg },
  sheetFoot: { paddingHorizontal: 22, paddingTop: space.md, gap: 10 },

  field: { gap: 7 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  switchWords: { flex: 1, minWidth: 0 },
  search: { justifyContent: 'center' },
  searchIcon: { position: 'absolute', left: 17, zIndex: 1 },
  searchInput: { borderRadius: radius.pill, paddingLeft: 48, paddingRight: space.md },
  searchFilled: { paddingRight: 48 },
  searchClear: { position: 'absolute', right: 13 },

  flush: { paddingHorizontal: 0 },
  state: { ...pageWidth, alignItems: 'flex-start', gap: space.sm, paddingHorizontal: 20, paddingVertical: 36 },
  stateTitle: { ...voice.section, fontSize: 25, lineHeight: 30, maxWidth: 560, color: brand.ink, marginTop: space.sm },
  stateText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, maxWidth: 560, color: brand.secondary },
  stateButton: { marginTop: space.md },
  closed: { justifyContent: 'center' },
});
