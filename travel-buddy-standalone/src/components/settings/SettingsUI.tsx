/**
 * SettingsUI — shared primitives for the Edit Profile & Settings hub.
 *
 * Visual language: the Rumazi system at its calmest. White paper, a large title whose last word hangs at the angle
 * of the brand, and groups of rows on a soft panel without outlines. Orange marks what is on and what saves.
 *
 * Exports:
 *   SettingsScreen   — page scaffold: header, large title, keyboard-avoiding scroll, NavBarFiller
 *   SettingsHeader   — sticky back + optional right-side save control; the small title once the large one has scrolled away
 *   SettingsSection  — group wrapper with a heading
 *   SettingsRow      — icon + title + subtitle + chevron/right control (min 44px)
 *   SettingsDivider  — hairline divider between rows in a group
 *   SaveButton       — idle / saving / saved / error states
 *   useUnsavedGuard  — asks before a page with unsaved edits is left
 *   FieldLabel / FieldHint / TextField — form field helpers
 *   ChipGrid         — multi/single select chips
 *   ToggleRow        — label + Switch row; SettingsSwitch — its switch alone
 *   RadioMark        — the one mark of a chosen row, for a row that says its own role and state
 *   SettingsButton   — an action inside a page or a panel; SettingsHeaderButton — one beside the back button
 *   SettingsNote     — what a page has to say about its settings, on a panel of its own; PanelMessage — in place of a section's rows
 *   SettingsSheetHeader — title and X of a sheet that a settings page opens
 *   SettingsState    — room for EmptyState / ErrorState, which keep their own distance from the edge
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Alert, Platform,
  ActivityIndicator, Switch, useWindowDimensions,
  type StyleProp, type ViewStyle, type SwitchProps, type TextInputProps, type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { KeyboardSafeView } from '../ui/KeyboardSafeView.tsx'; import { DraftDismiss, DraftInput } from '../ui/Modal.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronRight, Check, AlertCircle, RotateCcw, X, type LucideIcon } from 'lucide-react-native';
import { PP } from '../../theme/passportTokens.ts';
import { space, radius, type as t, avatar, icon, maxTextScale } from '../../theme/tokens.ts';
import { brand, corner, displayWidth, voice } from '../../theme/brand.ts';
import { lineGrowth } from '../../theme/textRoom.ts';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PlainBottomFiller } from '../../hooks/useBottomInset.ts';
import { useLeaveQuestion } from '../../hooks/useLeaveQuestion.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
import { webName, webState } from '../../lib/spokenOnWeb.ts'; import { WebSwitchStyle, webSwitch } from '../ui/webSwitch.tsx';

// ── Post-save success flow ──────────────────────────────────────────────────

/**
 * Universal post-save behavior: flash the SaveBar's 'saved' checkmark, then
 * automatically return the user to the previous screen — no manual Back press
 * after a successful save. Falls back to resetting to 'idle' when there is no
 * history to go back to. The pending timer is cleared on unmount so a user who
 * leaves early is never popped twice.
 */
export function useSavedThenBack(setSaveState: React.Dispatch<React.SetStateAction<SaveState>>, delayMs = 900) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return useCallback(() => {
    setSaveState('saved');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!router.canGoBack()) { setSaveState('idle'); return; }
      router.back();
      // Still here a moment later: something was typed meanwhile, and the
      // person chose to keep editing. It must be possible to save that too.
      timer.current = setTimeout(() => setSaveState(s => (s === 'saved' ? 'idle' : s)), 600);
    }, delayMs);
  }, [setSaveState, delayMs]);
}

// ── Unsaved-change guard ────────────────────────────────────────────────────

/**
 * "Discard changes?" before a page with unsaved edits is left, by a swipe, a
 * back button or the app itself. Not after a save, which clears `dirty`, and
 * not after a sign-out.
 *
 * `dirty` has to be known before the person tries to leave: the iPhone decides
 * by it whether a swipe may take the page away at all.
 */
export function useUnsavedGuard(dirty: boolean) {
  useLeaveQuestion(dirty, leave => {
    // RN's Alert.alert is a silent no-op on web — calling it here would block
    // every future back/tab-nav attempt with no dialog and no way out short of
    // a full reload. Use the browser's native confirm() there instead.
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(
        'You have unsaved changes. Are you sure you want to leave?',
      )) {
        leave();
      }
      return;
    }
    Alert.alert(
      'Discard changes?',
      'You have unsaved changes. Are you sure you want to leave?',
      [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: leave },
      ],
    );
  });
}

// ── Header ──────────────────────────────────────────────────────────────────

/** Where Back leads on most of these pages. */
const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/passport' as any));

export function SettingsHeader({
  title, right, bare, onBack = goBack, backLabel = 'Go back',
}: {
  title: string;
  right?: React.ReactNode;
  /** The large title of the page is in view and says it already. */
  bare?: boolean;
  /** For a page that belongs to another one than the Passport, when nothing lies below it. */
  onBack?: () => void;
  backLabel?: string;
}) {
  const insets = useSafeAreaInsets(), width = Math.min(useWindowDimensions().width, COLUMN);
  // Floor guards against the dynamic-island cutout on iPhone 14/15 Pro
  // models — some presentation contexts (modal stacks, re-mounted routes)
  // report a stale/zero insets.top before the safe-area frame settles,
  // which otherwise renders the title directly behind the notch.
  return (
    <View style={[st.header, !bare && st.headerRaised, { paddingTop: Math.max(insets.top + space.sm, Platform.OS === 'web' ? 0 : 54) }]}>
      <View style={st.headerRow}>
        <Pressable
          style={({ pressed }) => [st.headerBtn, pressed && st.pressed]}
          onPress={onBack}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={backLabel}
        >
          <ArrowLeft size={22} color={brand.ink} strokeWidth={2.3} />
        </Pressable>
        <View style={{ flex: 1 }}>
          {bare ? null : <Text style={st.headerTitle} numberOfLines={1} maxFontSizeMultiplier={Math.min(maxTextScale.title, lineGrowth(title, 17, width - 2 * space.xl - (right ? 176 : 112)))}>{title}</Text>}
        </View>
        <View style={st.headerRight}>{right ?? null}</View>
      </View>
    </View>
  );
}

/** An action beside the back button, as large and as round as it. */
export function SettingsHeaderButton({ icon: Icon, label, onPress, disabled, busy, testID }: {
  icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean; busy?: boolean; testID?: string;
}) {
  return (
    <Pressable
      style={({ pressed }) => [st.headerBtn, disabled && !busy && st.actionOff, pressed && st.pressed]}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }} {...webState({ busy: !!busy })}
      testID={testID}
    >
      {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Icon size={21} color={disabled ? brand.secondary : brand.ink} strokeWidth={2.3} />}
    </Pressable>
  );
}

/** The first row of a sheet: what it is for, and the way out. That one asks before it drops what was typed (DraftDismiss). */
export function SettingsSheetHeader({ title, onClose, closeLabel = 'Close' }: {
  title: string; onClose: () => void; closeLabel?: string;
}) {
  return (
    <View style={st.sheetHeader}>
      <Text accessibilityRole="header" style={st.sheetTitle}>{title}</Text>
      <DraftDismiss style={st.headerBtn} onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel={closeLabel}>
        <X size={21} color={brand.ink} strokeWidth={2.3} />
      </DraftDismiss>
    </View>
  );
}

// ── Screen scaffold ─────────────────────────────────────────────────────────

/** The large title: its last word hangs. It is as large as its longest line allows, also with enlarged system text. */
function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  const { width, fontScale } = useWindowDimensions();
  const cut = title.lastIndexOf(' ');
  const lead = cut > 0 ? title.slice(0, cut) : undefined, accent = title.slice(cut + 1);
  const room = Math.min(width, COLUMN) - 2 * space.xl;
  const size = Math.min(42, Math.floor(room / Math.max(displayWidth(lead ?? ''), displayWidth(accent)) / Math.max(1, fontScale)));
  return (
    <View>
      <TiltHeading lead={lead} accent={accent} size={size} accentColor={brand.strong} />
      {subtitle ? <Text style={st.pageSubtitle}>{subtitle}</Text> : null}
    </View>
  );
}

/** Where the large title has left the page, and the small one in the header takes over. */
const TITLE_GONE = 64;

export function SettingsScreen({
  title, subtitle, right, children, scrollRef, contentStyle, onBack, backLabel, onScroll,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  scrollRef?: React.Ref<ScrollView>;
  contentStyle?: StyleProp<ViewStyle>;
  /** See SettingsHeader. */
  onBack?: () => void;
  backLabel?: string;
  /** For a page that also moves something else as it is scrolled. */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
}) {
  const [bare, setBare] = useState(true);
  return (
    <View style={st.root}>
      <SettingsHeader title={title} right={right} bare={bare} onBack={onBack} backLabel={backLabel} />
      <KeyboardSafeView
        scrollViewRef={scrollRef}
        scrollViewProps={{ style: { flex: 1 }, scrollEventThrottle: 32, onScroll: (e) => { setBare(e.nativeEvent.contentOffset.y < TITLE_GONE); onScroll?.(e); } }}
        contentContainerStyle={[st.content, contentStyle]}
      >
        <PageTitle title={title} subtitle={subtitle} />
        {children}
        <PlainBottomFiller />
      </KeyboardSafeView>
    </View>
  );
}

/** EmptyState and ErrorState keep their own distance from the edge of the screen, so the page takes its own back. */
export function SettingsState({ children }: { children: React.ReactNode }) {
  return <View style={st.state}>{children}</View>;
}

// ── Section / rows ──────────────────────────────────────────────────────────

export function SettingsSection({
  title, subtitle, children, style,
}: {
  title?: string;
  subtitle?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[st.section, style]}>
      {title ? <Text accessibilityRole="header" style={st.sectionTitle}>{title}</Text> : null}
      {subtitle ? <Text style={st.sectionSubtitle}>{subtitle}</Text> : null}
      <View style={st.sectionCard}>{children}</View>
    </View>
  );
}

export function SettingsDivider() {
  return <View style={st.divider} />;
}

export function SettingsRow({
  icon, title, subtitle, onPress, right, chevron = true, danger, disabled, testID,
  accessibilityRole: arole, accessibilityState: astate, accessibilityLabel: alabel, accessibilityHint, valueText,
}: {
  icon?: React.ReactNode;
  title: string;
  subtitle?: string;
  onPress?: () => void;
  /** Right-side control (e.g. Switch, value text). Replaces the chevron. */
  right?: React.ReactNode;
  chevron?: boolean;
  danger?: boolean;
  disabled?: boolean;
  testID?: string;
  accessibilityRole?: 'button' | 'radio' | 'checkbox' | 'link' | 'menuitem' | 'none';
  accessibilityState?: { checked?: boolean; selected?: boolean; disabled?: boolean; expanded?: boolean; busy?: boolean };
  accessibilityHint?: string; accessibilityLabel?: string; /** Spoken after the title when `right` shows a value: the title alone is the name, so the row's own texts are silent. */ valueText?: string;
}) {
  const body = (
    <>
      {icon ? <View style={[st.rowIcon, danger && st.rowIconDanger]}>{icon}</View> : null}
      <View style={{ flex: 1 }}>
        <Text style={[st.rowTitle, danger && st.rowTitleDanger]}>{title}</Text>
        {/* Never cut off: several of these are the terms a person agrees to by the switch beside them. */}
        {subtitle ? <Text style={st.rowSubtitle}>{subtitle}</Text> : null}
      </View>
      {right !== undefined
        ? right
        : (onPress && chevron ? <ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} /> : null)}
    </>
  );
  if (!onPress) return <View style={st.row} testID={testID}>{body}</View>;
  return (
    <Pressable
      style={({ pressed }) => [st.row, pressed && st.rowPressed]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={arole ?? 'button'}
      accessibilityLabel={alabel ?? title} accessibilityHint={accessibilityHint}
      accessibilityState={astate} accessibilityValue={spokenValue(valueText || !alabel && subtitle)}
      {...webState(astate, arole)} {...webName(alabel ?? title, valueText || !alabel && subtitle)}
      testID={testID}
    >
      {body}
    </Pressable>
  );
}

/** A browser asks for the knob of a switched on Switch by a name of its own, and paints it green without it. */
const WEB_THUMB = Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : null;

/** The switch of ToggleRow, for a row that puts it together itself. It says its state itself, and is a switch without being told: in a browser a role given here made a second one without a name. */
export function SettingsSwitch({ accessibilityLabel, accessibilityState, accessibilityRole: _ownRole, ...props }: SwitchProps & { accessibilityLabel: string }) {
  return <><WebSwitchStyle /><Switch accessibilityLabel={accessibilityLabel} accessibilityState={{ checked: !!props.value, disabled: !!props.disabled, ...accessibilityState }} trackColor={{ true: brand.orange, false: OFF }} ios_backgroundColor={OFF} thumbColor="#FFFFFF" {...WEB_THUMB} {...webSwitch} {...props} /></>;
}

export function ToggleRow({
  title, subtitle, value, onValueChange, disabled, switchTestID,
}: {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
  /** testID for the Switch itself, so a test can read its value and disabled state. */
  switchTestID?: string;
}) {
  return (
    <SettingsRow
      title={title}
      subtitle={subtitle}
      right={
        <SettingsSwitch
          accessibilityState={{ checked: value, disabled: disabled }}
          accessibilityLabel={title}
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          testID={switchTestID}
        />
      }
    />
  );
}

/** The mark of a list to choose one from. Only a drawing: the row says its role and whether it is chosen. */
export function RadioMark({ on }: { on: boolean }) {
  return (
    <View style={[st.radio, on && st.radioOn]}>
      {on ? <Check size={15} color={brand.ink} strokeWidth={3.2} /> : null}
    </View>
  );
}

// ── Actions and notes ───────────────────────────────────────────────────────

/** `main`: the one thing to do on the page. `quiet` stands on paper, `paper` on a panel. */
type ButtonTone = 'main' | 'ink' | 'quiet' | 'paper' | 'danger';

export function SettingsButton({
  label, onPress, icon: Icon, tone = 'quiet', small, busy, disabled, testID,
  accessibilityLabel, accessibilityRole = 'button', style,
}: {
  label: string;
  onPress: () => void;
  icon?: LucideIcon;
  tone?: ButtonTone;
  /** As wide as its words, for a place inside a panel or beside a heading. */
  small?: boolean;
  /** Shows that it is at work. It does not switch the button off: `disabled` does. */
  busy?: boolean;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: 'button' | 'link';
  style?: StyleProp<ViewStyle>;
}) {
  const off = !!disabled && !busy, ink = off ? brand.secondary : tone === 'ink' ? brand.paper : tone === 'danger' ? DANGER : brand.ink;
  return (
    <Pressable
      style={({ pressed }) => [st.action, small && st.actionSmall, st[tone], off && st.actionOff, pressed && st.pressed, style]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }} {...webState({ busy: !!busy })}
      testID={testID}
    >
      {busy ? <ActivityIndicator size="small" color={ink} /> : Icon ? <Icon size={small ? 17 : 19} color={ink} strokeWidth={2.3} /> : null}
      <Text style={[st.actionText, small && st.actionTextSmall, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

export function SettingsNote({ children, icon: Icon, tone, alert, testID }: {
  children: React.ReactNode; icon?: LucideIcon; testID?: string;
  /** `on`: something is in force now, and the page says so. */
  tone?: 'danger' | 'on';
  /** Read out as soon as it appears. */
  alert?: boolean;
}) {
  return (
    <View style={[st.note, tone === 'danger' && st.noteDanger, tone === 'on' && st.noteOn]} testID={testID}>
      {Icon ? <View style={st.noteIcon}><Icon size={20} color={tone === 'danger' ? DANGER : brand.ink} strokeWidth={2.2} /></View> : null}
      <Text accessibilityRole={alert ? 'alert' : undefined} style={[st.noteText, tone === 'danger' && st.noteTextDanger, tone === 'on' && st.noteTextOn]}>{children}</Text>
    </View>
  );
}

/** What a section says in place of its rows: it could not be read, or there is nothing to choose. */
export function PanelMessage({ children, onRetry, retryLabel = 'Try again', testID }: {
  children: React.ReactNode; onRetry?: () => void; retryLabel?: string; testID?: string;
}) {
  return (
    <View style={st.panelMessage} testID={testID}>
      <Text style={st.panelMessageText}>{children}</Text>
      {onRetry ? <SettingsButton small tone="ink" label={retryLabel} onPress={onRetry} /> : null}
    </View>
  );
}

// ── Save button ─────────────────────────────────────────────────────────────

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function SaveButton({
  state, onPress, disabled, label = 'Save', testID,
}: {
  state: SaveState;
  onPress: () => void;
  disabled?: boolean;
  label?: string;
  testID?: string;
}) {
  const isDisabled = disabled || state === 'saving' || state === 'saved', off = isDisabled && state !== 'saved' && state !== 'saving';
  return (
    <Pressable
      style={[
        st.saveBtn,
        state === 'saved' && st.saveBtnSaved,
        state === 'error' && st.saveBtnError,
        off && st.saveBtnDisabled,
      ]}
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={state === 'saved' ? 'Saved' : state === 'error' ? 'Retry' : label}
      accessibilityState={{ busy: state === 'saving', disabled: isDisabled }} {...webState({ busy: state === 'saving' })}
      testID={testID}
    >
      {state === 'saving' ? (
        <ActivityIndicator size="small" color={PP.paper} />
      ) : state === 'saved' ? (
        <Check size={16} color={PP.paper} />
      ) : state === 'error' ? (
        <RotateCcw size={14} color={off ? brand.secondary : PP.paper} />
      ) : null}
      <Text style={[st.saveBtnText, off && st.saveBarTextOff]}>
        {state === 'saved' ? 'Saved' : state === 'error' ? 'Retry' : label}
      </Text>
    </Pressable>
  );
}

/** Full-width version for bottom-of-form saves. */
export function SaveBar({
  state, onPress, disabled, error, label = 'Save changes', testID,
}: {
  state: SaveState;
  onPress: () => void;
  disabled?: boolean;
  error?: string | null;
  label?: string;
  testID?: string;
}) {
  return (
    <View style={{ gap: space.sm, marginTop: space.md }}>
      {error ? (
        <View style={st.errorBanner}>
          <AlertCircle size={16} color={DANGER} />
          <Text accessibilityRole="alert" style={st.errorBannerText}>{error}</Text>
        </View>
      ) : null}
      <Pressable
        style={[
          st.saveBar,
          state === 'saved' && st.saveBtnSaved,
          (disabled && (state === 'idle' || state === 'error')) && st.saveBarOff,
        ]}
        onPress={onPress}
        disabled={disabled || state === 'saving' || state === 'saved'}
        accessibilityState={{ busy: state === 'saving', disabled: disabled || state === 'saving' || state === 'saved' }} {...webState({ busy: state === 'saving' })}
        accessibilityRole="button"
        accessibilityLabel={state === 'saved' ? 'Saved' : state === 'error' ? 'Retry' : label}
        testID={testID}
      >
        {state === 'saving' ? (
          <ActivityIndicator size="small" color={brand.ink} />
        ) : state === 'saved' ? (
          <><Check size={18} color={brand.paper} strokeWidth={2.4} /><Text style={[st.saveBarText, st.saveBarTextSaved]}>Saved</Text></>
        ) : state === 'error' ? (
          <><RotateCcw size={16} color={disabled ? brand.secondary : brand.ink} strokeWidth={2.4} /><Text style={[st.saveBarText, disabled && st.saveBarTextOff]}>Retry</Text></>
        ) : (
          <Text style={[st.saveBarText, disabled && st.saveBarTextOff]}>{label}</Text>
        )}
      </Pressable>
    </View>
  );
}

// ── Form helpers ────────────────────────────────────────────────────────────

export function FieldLabel({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <View style={st.fieldLabelRow}>
      <Text style={st.fieldLabel}>{children}</Text>
      {right ?? null}
    </View>
  );
}

/** `inRow`: the hint stands on a section's card itself, where nothing around it keeps it off the edge. */
export function FieldHint({ children, tone, inRow }: { children: React.ReactNode; tone?: 'error' | 'success'; inRow?: boolean }) {
  return (
    <Text style={[st.fieldHint, inRow && st.fieldHintInRow, tone === 'error' && st.hintError, tone === 'success' && st.hintSuccess]}>
      {children}
    </Text>
  );
}

export function TextField(props: TextInputProps) {
  return (
    <DraftInput
      placeholderTextColor={brand.secondary}
      {...props}
      style={[st.input, props.style]}
    />
  );
}

export function ChipGrid({
  options, selected, onToggle, mode = 'checkbox',
}: {
  options: { key: string; label: string }[];
  selected: string[];
  onToggle: (key: string) => void;
  mode?: 'radio' | 'checkbox' | 'button';
}) {
  return (
    <View style={st.chipGrid}>
      {options.map(({ key, label }) => {
        const on = selected.includes(key);
        return (
          <Pressable
            key={key}
            style={[st.chip, on && st.chipOn]}
            onPress={() => onToggle(key)}
            accessibilityRole={mode}
            accessibilityState={mode === 'button' ? { selected: on } : { selected: on, checked: on }} {...webState({ selected: on }, mode)}
          >
            <Text style={[st.chipText, on && st.chipTextOn]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

/** The column of a settings page, on a screen wider than a phone. */
const COLUMN = 720;
/** A switch that is off still shows its shape on the soft panel: 3.2:1. */
const OFF = '#8A8A92';
/** Lines and outlines on paper and on the soft panel. */
const LINE = '#DFE0E5'; /** Under a button that cannot be pressed now, whatever its color was: seen on paper and on the soft panel, 4.6:1 under quiet words. */ const OFF_GROUND = '#E9EAED';
/** Red words on the pale red panel, 5.8:1. PP.seal reaches 4.4:1 there. */
const DANGER = '#B3261E'; /** A browser rings the field that is being filled in, in blue. Here the ring is of ink, on the line of the field. */ const FIELD_RING = Platform.OS === 'web' ? { outlineColor: brand.ink, outlineWidth: 2, outlineOffset: -1.5 } : null;

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  header: { paddingHorizontal: space.xl, paddingBottom: space.sm, backgroundColor: brand.paper, borderBottomWidth: 1, borderBottomColor: 'transparent' },
  headerRaised: { borderBottomColor: LINE },
  // The bar has the side space already, so its row is as wide as the column's content.
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, width: '100%', maxWidth: COLUMN - 2 * space.xl, alignSelf: 'center' },
  headerBtn: { width: avatar.s44, height: avatar.s44, borderRadius: radius.pill, backgroundColor: brand.soft, justifyContent: 'center', alignItems: 'center' },
  headerRight: { minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
  headerTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  sheetHeader: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, width: '100%', maxWidth: COLUMN, alignSelf: 'center',
    paddingHorizontal: space.xl, paddingTop: space.xl, paddingBottom: space.md,
  },
  sheetTitle: { ...voice.section, flex: 1, color: brand.ink },
  pageSubtitle: { fontSize: 16, lineHeight: 22, color: brand.secondary, letterSpacing: -0.2 },
  content: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: space.xl, paddingTop: space.sm, paddingBottom: space.xl, gap: space.xxl },

  state: { marginHorizontal: -space.xl },

  radio: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, borderWidth: 2, borderColor: OFF, backgroundColor: brand.paper,
    alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { backgroundColor: brand.orange, borderColor: brand.orange },

  action: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    minHeight: 54, borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: space.md,
  },
  actionSmall: { maxWidth: '100%', minHeight: 44, paddingHorizontal: space.lg, paddingVertical: space.sm, alignSelf: 'flex-start' },
  actionOff: { backgroundColor: OFF_GROUND },
  actionText: { ...voice.button, flexShrink: 1, textAlign: 'center' },
  actionTextSmall: { fontSize: 15, letterSpacing: -0.25 },
  main: { backgroundColor: brand.orange, minHeight: 56 },
  ink: { backgroundColor: brand.ink },
  quiet: { backgroundColor: brand.soft },
  paper: { backgroundColor: brand.paper },
  danger: { backgroundColor: PP.sealLight },

  note: { flexDirection: 'row', gap: space.md, backgroundColor: brand.soft, borderRadius: corner.tile, padding: space.lg },
  noteDanger: { backgroundColor: PP.sealLight },
  noteIcon: { paddingTop: 1 },
  noteText: { flex: 1, fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  noteTextDanger: { color: DANGER, fontWeight: '600' },
  noteOn: { backgroundColor: brand.tint },
  noteTextOn: { color: brand.ink, fontWeight: '600' },
  panelMessage: { padding: space.lg, gap: space.md },
  panelMessageText: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },

  section: { gap: space.xs },
  sectionTitle: { ...voice.card, color: brand.ink, marginBottom: 4 },
  sectionSubtitle: { fontSize: 14, lineHeight: 20, color: brand.secondary, marginBottom: 6 },
  sectionCard: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
  divider: { height: 1, backgroundColor: LINE, marginLeft: space.lg, marginRight: space.lg },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: 14,
    minHeight: 60,
  },
  rowPressed: { backgroundColor: LINE },
  rowIcon: {
    width: avatar.s40, height: avatar.s40, borderRadius: 13,
    backgroundColor: brand.paper,
    alignItems: 'center', justifyContent: 'center',
  },
  rowIconDanger: { backgroundColor: PP.sealLight },
  rowTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  rowTitleDanger: { color: PP.seal },
  rowSubtitle: { fontSize: 14, lineHeight: 19, color: brand.secondary, marginTop: 2 },

  saveBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: brand.ink, borderRadius: radius.pill,
    paddingHorizontal: space.lg, paddingVertical: 10, minWidth: 76, minHeight: 44,
  },
  saveBtnSaved: { backgroundColor: '#2E7D5B' },
  saveBtnError: { backgroundColor: PP.seal },
  saveBtnDisabled: { backgroundColor: OFF_GROUND },
  saveBtnText: { fontSize: 15, lineHeight: 20, color: brand.paper, fontWeight: '700' },

  saveBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: brand.orange, borderRadius: radius.pill,
    paddingHorizontal: space.xl, paddingVertical: 16, minHeight: 56,
  },
  saveBarOff: { backgroundColor: brand.soft },
  saveBarText: { ...voice.button, color: brand.ink },
  saveBarTextSaved: { color: brand.paper },
  saveBarTextOff: { color: brand.secondary },

  errorBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: PP.sealLight, borderRadius: 16, padding: 14,
  },
  errorBannerText: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: DANGER, flex: 1 },

  fieldLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  fieldLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  fieldHint: { fontSize: 13, lineHeight: 18, color: brand.secondary, marginTop: 2 },
  fieldHintInRow: { fontSize: 14, lineHeight: 19, paddingHorizontal: space.lg, paddingVertical: 14, marginTop: 0 },
  hintError: { color: PP.seal },
  hintSuccess: { color: '#2E7D5B' },
  input: {
    ...t.body, fontSize: 16, lineHeight: undefined, color: brand.ink,
    backgroundColor: brand.paper,
    borderWidth: 1.5, borderColor: OFF,
    borderRadius: 16,
    paddingHorizontal: space.lg, paddingVertical: space.md,
    minHeight: 52, ...FIELD_RING,
  },

  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    paddingHorizontal: space.lg, paddingVertical: 10, borderRadius: radius.pill,
    borderWidth: 1.5, borderColor: LINE, backgroundColor: brand.paper,
    minHeight: 44, justifyContent: 'center',
  },
  chipOn: { backgroundColor: brand.ink, borderColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  chipTextOn: { color: brand.paper },
});

/** The box of TextField, for what stands in a form like a field and is none: a search box, a picker, a date. */
export const fieldBox = st.input;
