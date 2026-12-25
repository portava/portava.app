/**
 * SettingsUI — shared primitives for the Edit Profile & Settings hub.
 *
 * Visual language: warm ivory surfaces (PP.paper #F8F3E8), dark-green ink
 * (PP.ink #1A3A2A), grouped-list rows — matches the Passport aesthetic.
 *
 * Exports:
 *   SettingsScreen   — page scaffold: ivory bg, header, keyboard-avoiding scroll, NavBarFiller
 *   SettingsHeader   — sticky back + title + optional right-side save control
 *   SettingsSection  — group wrapper with uppercase Courier heading
 *   SettingsRow      — icon + title + subtitle + chevron/right control (min 44px)
 *   SettingsDivider  — hairline divider between rows in a group
 *   SaveButton       — idle / saving / saved / error states
 *   useUnsavedGuard  — asks before a page with unsaved edits is left
 *   FieldLabel / FieldHint / TextField — form field helpers
 *   ChipGrid         — multi/single select chips
 *   ToggleRow        — label + Switch row
 */
import React, { useCallback, useEffect, useRef } from 'react';
import {
  View, Text, TextInput, Pressable, ScrollView, StyleSheet, Alert, Platform,
  ActivityIndicator, Switch,
  type StyleProp, type ViewStyle, type TextInputProps,
} from 'react-native';
import { KeyboardSafeView } from '../ui/KeyboardSafeView.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, AlertCircle, RotateCcw } from 'lucide-react-native'; import { ArrowLeft, ChevronRight } from '../icons/directional.tsx';
import { PP } from '../../theme/passportTokens.ts';
import { space, radius, type as t } from '../../theme/tokens.ts';
import { PlainBottomFiller } from '../../hooks/useBottomInset.ts';
import { useLeaveQuestion } from '../../hooks/useLeaveQuestion.ts'; import { tr } from '../../i18n/index.ts';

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
        tr('settings.youHaveUnsavedChangesSureWantLeave'),
      )) {
        leave();
      }
      return;
    }
    Alert.alert(
      tr('common.discardChanges'),
      tr('settings.youHaveUnsavedChangesSureWantLeave'),
      [
        { text: tr('common.keepEditing'), style: 'cancel' },
        { text: tr('common.discard'), style: 'destructive', onPress: leave },
      ],
    );
  });
}

// ── Header ──────────────────────────────────────────────────────────────────

export function SettingsHeader({
  title, subtitle, right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  // Floor guards against the dynamic-island cutout on iPhone 14/15 Pro
  // models — some presentation contexts (modal stacks, re-mounted routes)
  // report a stale/zero insets.top before the safe-area frame settles,
  // which otherwise renders the title directly behind the notch.
  return (
    <View style={[st.header, { paddingTop: Math.max(insets.top + space.sm, 54) }]}>
      <Pressable
        style={st.headerBtn}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/passport' as any))}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={tr('common.goBack')}
      >
        <ArrowLeft size={22} color={PP.ink} />
      </Pressable>
      <View style={{ flex: 1, alignItems: 'center' }}>
        <Text style={st.headerTitle} numberOfLines={2}>{title}</Text>
        {subtitle ? <Text style={st.headerSubtitle} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      <View style={st.headerRight}>{right ?? null}</View>
    </View>
  );
}

// ── Screen scaffold ─────────────────────────────────────────────────────────

export function SettingsScreen({
  title, subtitle, right, children, scrollRef, contentStyle,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  scrollRef?: React.Ref<ScrollView>;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={st.root}>
      <SettingsHeader title={title} subtitle={subtitle} right={right} />
      <KeyboardSafeView
        scrollViewRef={scrollRef}
        scrollViewProps={{ style: { flex: 1 } }}
        contentContainerStyle={[st.content, contentStyle]}
      >
        {children}
        <PlainBottomFiller />
      </KeyboardSafeView>
    </View>
  );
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
      {title ? <Text style={st.sectionTitle}>{title}</Text> : null}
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
  accessibilityRole: arole, accessibilityState: astate, accessibilityLabel: alabel,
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
  accessibilityState?: { checked?: boolean; selected?: boolean; disabled?: boolean; expanded?: boolean };
  accessibilityLabel?: string;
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
        : (onPress && chevron ? <ChevronRight size={18} color={PP.inkMuted} /> : null)}
    </>
  );
  if (!onPress) return <View style={st.row} testID={testID}>{body}</View>;
  return (
    <Pressable
      style={({ pressed }) => [st.row, pressed && { opacity: 0.7 }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={arole ?? 'button'}
      accessibilityLabel={alabel ?? title}
      accessibilityState={astate} aria-checked={astate?.checked} {...pressedBySpace(arole, onPress)}
      testID={testID}
    >
      {body}
    </Pressable>
  );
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
        <Switch
          accessibilityState={{ checked: value, disabled: disabled }}
          accessibilityLabel={title}
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          testID={switchTestID}
          trackColor={{ true: PP.inkLight, false: PP.paperShadow }}
          thumbColor="#FFFFFF"
        />
      }
    />
  );
}

// ── Save button ─────────────────────────────────────────────────────────────

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function SaveButton({
  state, onPress, disabled, label = tr('common.save'), testID,
}: {
  state: SaveState;
  onPress: () => void;
  disabled?: boolean;
  label?: string;
  testID?: string;
}) {
  const isDisabled = disabled || state === 'saving' || state === 'saved';
  return (
    <Pressable
      style={[
        st.saveBtn,
        state === 'saved' && st.saveBtnSaved,
        state === 'error' && st.saveBtnError,
        isDisabled && state !== 'saved' && state !== 'saving' && st.saveBtnDisabled,
      ]}
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={state === 'saved' ? tr('settings.saved') : state === 'error' ? tr('common.retry') : label}
      accessibilityState={{ busy: state === 'saving', disabled: isDisabled }}
      testID={testID}
    >
      {state === 'saving' ? (
        <ActivityIndicator size="small" color={PP.paper} />
      ) : state === 'saved' ? (
        <Check size={16} color={PP.paper} />
      ) : state === 'error' ? (
        <RotateCcw size={14} color={PP.paper} />
      ) : null}
      <Text style={st.saveBtnText}>
        {state === 'saved' ? tr('settings.saved') : state === 'error' ? tr('common.retry') : label}
      </Text>
    </Pressable>
  );
}

/** Full-width version for bottom-of-form saves. */
export function SaveBar({
  state, onPress, disabled, error, label = tr('settings.saveChanges'),
}: {
  state: SaveState;
  onPress: () => void;
  disabled?: boolean;
  error?: string | null;
  label?: string;
}) {
  return (
    <View style={{ gap: space.sm, marginTop: space.md }}>
      {error ? (
        <View style={st.errorBanner}>
          <AlertCircle size={16} color={PP.seal} />
          <Text accessibilityRole="alert" style={st.errorBannerText}>{error}</Text>
        </View>
      ) : null}
      <Pressable
        style={[
          st.saveBar,
          state === 'saved' && st.saveBtnSaved,
          (disabled && state === 'idle') && st.saveBtnDisabled,
        ]}
        onPress={onPress}
        disabled={disabled || state === 'saving' || state === 'saved'}
        accessibilityState={{ busy: state === 'saving', disabled: disabled || state === 'saving' || state === 'saved' }}
        accessibilityRole="button"
        accessibilityLabel={state === 'saved' ? tr('settings.saved') : state === 'error' ? tr('common.retry') : label}
      >
        {state === 'saving' ? (
          <ActivityIndicator size="small" color={PP.paper} />
        ) : state === 'saved' ? (
          <><Check size={16} color={PP.paper} /><Text style={st.saveBarText}>{tr('settings.saved')}</Text></>
        ) : state === 'error' ? (
          <><RotateCcw size={14} color={PP.paper} /><Text style={st.saveBarText}>{tr('common.retry')}</Text></>
        ) : (
          <Text style={st.saveBarText}>{label}</Text>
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
    <TextInput
      placeholderTextColor={PP.inkMuted + '99'}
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
  mode?: 'radio' | 'checkbox';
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
            accessibilityState={{ selected: on }}
          >
            <Text style={[st.chipText, on && st.chipTextOn]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: PP.paper },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingBottom: space.md,
    backgroundColor: PP.paper,
    borderBottomWidth: 1, borderBottomColor: PP.borderLight,
  },
  headerBtn: { width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'flex-start' },
  headerRight: { minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
  headerTitle: { ...t.heading, color: PP.ink, textAlign: 'center' },
  headerSubtitle: { ...t.small, color: PP.inkMuted, fontSize: 11, marginTop: 1, textAlign: 'center' },
  content: { padding: space.lg, gap: space.xl },

  section: { gap: space.xs },
  sectionTitle: {
    fontFamily: 'Courier', fontSize: 11, fontWeight: '700',
    color: PP.inkMuted, letterSpacing: 1.4, textTransform: 'uppercase',
    marginBottom: 2,
  },
  sectionSubtitle: { ...t.small, color: PP.inkMuted, fontSize: 12, lineHeight: 17, marginBottom: 4 },
  sectionCard: {
    backgroundColor: '#FFFDF7',
    borderRadius: radius.md,
    borderWidth: 1, borderColor: PP.borderLight,
    overflow: 'hidden',
  },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: PP.borderLight, marginStart: space.lg },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md,
    minHeight: 52,
  },
  rowIcon: {
    width: 34, height: 34, borderRadius: 10,
    backgroundColor: PP.paperDeep,
    alignItems: 'center', justifyContent: 'center',
  },
  rowIconDanger: { backgroundColor: PP.sealLight },
  rowTitle: { ...t.body, color: PP.ink, fontWeight: '600' },
  rowTitleDanger: { color: PP.seal },
  rowSubtitle: { ...t.small, color: PP.inkMuted, fontSize: 12, marginTop: 1, lineHeight: 16 },

  saveBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: PP.ink, borderRadius: radius.pill,
    paddingHorizontal: space.lg, paddingVertical: 8, minWidth: 68, minHeight: 36,
  },
  saveBtnSaved: { backgroundColor: '#2E7D5B' },
  saveBtnError: { backgroundColor: PP.seal },
  saveBtnDisabled: { opacity: 0.4 },
  saveBtnText: { ...t.small, color: PP.paper, fontWeight: '700' },

  saveBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: PP.ink, borderRadius: radius.pill,
    paddingVertical: 14, minHeight: 48,
  },
  saveBarText: { ...t.bodyStrong, color: PP.paper, fontWeight: '700', fontSize: 15, flexShrink: 1 },

  errorBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: PP.sealLight, borderRadius: radius.sm,
    borderWidth: 1, borderColor: PP.seal + '40', padding: space.md,
  },
  errorBannerText: { ...t.small, color: PP.seal, flex: 1 },

  fieldLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  fieldLabel: {
    fontFamily: 'Courier', fontSize: 11, fontWeight: '700',
    color: PP.inkMuted, letterSpacing: 1.2, textTransform: 'uppercase',
  },
  fieldHint: { ...t.small, color: PP.inkMuted, fontSize: 11, marginTop: 2, lineHeight: 15 },
  fieldHintInRow: { paddingHorizontal: space.lg, paddingVertical: space.sm, marginTop: 0 },
  hintError: { color: PP.seal },
  hintSuccess: { color: '#2E7D5B' },
  input: {
    ...t.body, lineHeight: undefined, color: PP.ink,
    backgroundColor: '#FFFDF7',
    borderWidth: 1, borderColor: PP.border,
    borderRadius: radius.sm,
    paddingHorizontal: space.md, paddingVertical: space.md,
    minHeight: 44,
  },

  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.pill,
    borderWidth: 1, borderColor: PP.border, backgroundColor: '#FFFDF7',
    minHeight: 32, justifyContent: 'center',
  },
  chipOn: { backgroundColor: PP.ink, borderColor: PP.ink },
  chipText: { ...t.small, color: PP.ink, fontSize: 12, fontWeight: '600' },
  chipTextOn: { color: PP.paper },
});

/** In a browser the space bar chooses a radio button. react-native-web listens for Enter only (and ignores the checked state). */
function pressedBySpace(role: string | undefined, onPress: () => void): object | null {
  if (Platform.OS !== 'web' || (role !== 'radio' && role !== 'checkbox')) return null;
  return { onKeyDown: (event: { key: string; preventDefault(): void }) => { if (event.key === ' ') { event.preventDefault(); onPress(); } } };
}
