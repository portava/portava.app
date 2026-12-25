import { memoryEditPatch } from '../../src/services/memoryEditPatch.ts'; import { ltrInput } from '../../src/i18n/direction';
/**
 * Memory edit screen — /memory/edit?id=<uuid>
 *
 * Lets the owner change title, caption, visibility, location and explicit
 * start/end times. Navigates back to the detail screen on success.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { z } from 'zod';
import {
  View, Text, Pressable, TextInput,
  StyleSheet, ActivityIndicator,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { router, useLocalSearchParams, Redirect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X, Globe, Users, Lock, Eye, MapPin, ChevronDown } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import {
  getMemory, updateMemory, newMemoryOperationId, type Memory, type MemoryVisibility,
} from '../../src/services/memories';
import { useSession } from '../../src/context/SessionContext.tsx';
import { supabase } from '../../src/lib/supabase.ts';
import { memoryOwnerSessionId, type MemoryOwnerRequest } from '../../src/services/memoryOwnerRequest.ts';
import { MemoryNarrativeDraft } from '../../src/features/memories/MemoryNarrativeDraft.tsx';
import { WritingAssistControl } from '../../src/platform/input-assistance/compass/WritingAssistControl.tsx';
import { AI_WRITING_FIELD_IDS } from '../../src/platform/input-assistance/compass/compassFields.ts';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { placeToLocationFields } from '../../src/lib/location/locationPayload'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { formatISODay } from '../../src/lib/dateTime/formatters.ts'; import { typedInstant } from '../../src/lib/planTime.ts'; import { TryAgain } from '../../src/components/ui/TryAgain.tsx';
import type { Place } from '../../src/lib/location/placeTypes'; import { MemoryTypePicker } from '../../src/features/memories/canonical/MemoryTypePicker.tsx'; import { isMemoryType, memoryPlaceLine, occurrenceNameOfPick, shownPlace, type MemoryType } from '../../src/features/memories/canonical/memoryCanonical.ts'; import { latinDigits, tr } from '../../src/i18n/index.ts'; // H40/H71; on this line so no cited line moves

// ── Visibility options ────────────────────────────────────────────────────────

const VISIBILITY_OPTIONS: {
  value: MemoryVisibility;
  label: string;
  desc: string;
  icon: React.ReactNode;
}[] = [
  { value: 'public',       label: tr('common.public'),    desc: tr('memories.everyone'),       icon: <Globe  size={15} color={color.success} /> },
  { value: 'friends_only', label: tr('common.friends'),   desc: tr('memories.mutualFollows'), icon: <Users  size={15} color={color.signal} /> },
  { value: 'trip_crew',    label: tr('memories.tripCrew'), desc: tr('memories.tripMembers'),   icon: <Eye    size={15} color={color.deep} /> },
  { value: 'only_me',      label: tr('memories.onlyMe'),   desc: tr('memories.privateDraft'),  icon: <Lock   size={15} color={color.mute} /> },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a Place-like object from existing memory location fields so the
 *  picker row shows the saved city name on first load. */
function memoryToPlace(memory: Memory): Place | null {
  if (!memory.locationCity && !memory.locationCountry) return null;
  return {
    id: memory.placeId ?? '',
    displayName: memoryPlaceLine(memory), // H71: the place's name as recorded, when the server serves it; otherwise city, country as before
    name: memory.locationCity ?? memory.locationCountry ?? '',
    city: memory.locationCity ?? undefined,
    country: memory.locationCountry ?? undefined,
    lat: memory.locationLat ?? undefined,
    lng: memory.locationLng ?? undefined,
    type: 'city',
  } as Place;
}

type MemoryTimeDraft = {
  original: string | null;
  date: string;
  time: string;
  offset: string;
  touched: boolean;
  cleared: boolean;
};

const memoryTimeSchema = z.string().datetime({ offset: true });

/** "18:30" is a whole time too: the seconds are nothing a person has to type. */
const withSeconds = (time: string) => (/^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time);

/** The time as it is saved, for reading: "Mon, Mar 2, 2026 at 19:00 (UTC+00:00)". */
function savedTimeText(original: string): string {
  const draft = memoryTimeDraft(original);
  if (!draft.date) return original;
  const day = formatISODay(draft.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  return tr('memories.savedMoment', { day, time: draft.time.slice(0, 5), clock: `UTC${draft.offset === 'Z' ? '' : draft.offset}` });
}

/** What this phone's clock is ahead of UTC at the day and time typed, "+09:00"; null until both are whole. */
function phoneOffset(draft: MemoryTimeDraft): string | null {
  const wall = `${draft.date}T${withSeconds(draft.time).slice(0, 8)}`;
  if (!memoryTimeSchema.safeParse(`${wall}Z`).success) return null;
  const instant = typedInstant(wall, null);
  if (instant === null) return null;
  const minutes = Math.round((Date.parse(`${wall}Z`) - instant) / 60_000), size = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${String(Math.floor(size / 60)).padStart(2, '0')}:${String(size % 60).padStart(2, '0')}`;
}

function memoryTimeDraft(original: string | null | undefined): MemoryTimeDraft {
  const parts = original?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})$/);
  return { original: original ?? null, date: parts?.[1] ?? '', time: parts?.[2] ?? '',
    offset: parts?.[3] ?? '', touched: false, cleared: false };
}

function memoryTimeValue(draft: MemoryTimeDraft, bound: 'start' | 'end'):
  { ok: true; value: string | null | undefined } | { ok: false; message: string } {
  if (!draft.touched) return { ok: true, value: undefined };
  if (draft.cleared) return { ok: true, value: null };
  const time = withSeconds(draft.time), value = `${draft.date}T${time}${draft.offset}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)
    || !/^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(time)
    || !/^(Z|[+-]\d{2}:?\d{2})$/.test(draft.offset)
    || !memoryTimeSchema.safeParse(value).success || !Number.isFinite(Date.parse(value))) {
    return { ok: false, message: tr('memories.enterCompleteDateYyyyMmDdTime', { bound: boundWord(bound) }) };
  }
  return { ok: true, value: value === draft.original ? undefined : value };
}

function memoryTimeInstant(value: string): { wholeSecond: number; fraction: string } | null {
  const parts = value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/);
  if (!parts || !memoryTimeSchema.safeParse(value).success) return null;
  const wholeSecond = Date.parse(`${parts[1]}${parts[3]}`);
  return Number.isFinite(wholeSecond) ? { wholeSecond, fraction: parts[2] ?? '' } : null;
}

function memoryTimeBefore(earlier: string, later: string): boolean {
  const earlierInstant = memoryTimeInstant(earlier);
  const laterInstant = memoryTimeInstant(later);
  if (!earlierInstant || !laterInstant) return false;
  if (earlierInstant.wholeSecond !== laterInstant.wholeSecond) return earlierInstant.wholeSecond < laterInstant.wholeSecond;
  const precision = Math.max(earlierInstant.fraction.length, laterInstant.fraction.length);
  return earlierInstant.fraction.padEnd(precision, '0') < laterInstant.fraction.padEnd(precision, '0');
}

function MemoryTimeInputs({ bound, value, onChange, disabled }: {
  bound: 'start' | 'end'; value: MemoryTimeDraft; onChange: (next: MemoryTimeDraft) => void; disabled: boolean;
}) {
  const label = bound === 'start' ? tr('memories.start') : tr('memories.end');
  const phone = phoneOffset(value);
  return (
    <View style={s.section}>
      <Text style={s.sectionLabel}>{tr('memories.dateAndTime', { label })}</Text>
      {(value.cleared || (!value.original && !value.touched)) && <Text style={s.timeHelp}>{tr('memories.notSet', { label })}</Text>}
      {value.original !== null && <Text style={s.timeHelp}>{tr('memories.saved2', { bound: boundWord(bound), original: savedTimeText(value.original) })}</Text>}
      <Text style={s.timeHelp}>{tr('memories.dateYyyyMmDd')}</Text>
      <TextInput testID={`memory-${bound}-date`} accessibilityLabel={tr('memories.dateYyyyMmDd2', { label })}
        style={[s.input, ltrInput()]} value={value.date} placeholder="2026-03-02" editable={!disabled} autoCorrect={false} autoCapitalize="none"
        onChangeText={date => onChange({ ...value, date: latinDigits(date), touched: true, cleared: false })} />
      <Text style={s.timeHelp}>{tr('memories.time24HourHhMmSsFractional')}</Text>
      <TextInput testID={`memory-${bound}-time`} accessibilityLabel={tr('memories.timeHhMmSs', { label })}
        style={[s.input, ltrInput()]} value={value.time} placeholder="18:30" editable={!disabled} autoCorrect={false} autoCapitalize="none"
        onChangeText={time => onChange({ ...value, time: latinDigits(time), touched: true, cleared: false })} />
      <Text style={s.timeHelp}>{tr('memories.utcOffsetZMeansUtcExample05')}</Text>
      <TextInput testID={`memory-${bound}-offset`} accessibilityLabel={tr('memories.utcOffset', { label })}
        style={[s.input, ltrInput()]} value={value.offset} placeholder="+09:00" editable={!disabled} autoCorrect={false} autoCapitalize="none"
        onChangeText={offset => onChange({ ...value, offset: latinDigits(offset), touched: true, cleared: false })} />
      {phone !== null && phone !== value.offset && <Pressable accessibilityRole="button" disabled={disabled} testID={`memory-${bound}-phone-clock`}
        onPress={() => onChange({ ...value, offset: phone, touched: true, cleared: false })}>
        <Text style={s.backLinkText}>{tr('memories.useThisPhonesClock', { clock: `UTC${phone}` })}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.clear', { bound: boundWord(bound) })} disabled={disabled}
        onPress={() => onChange({ ...value, date: '', time: '', offset: '', touched: true, cleared: true })}>
        <Text style={s.backLinkText}>{tr('memories.clear', { bound: boundWord(bound) })}</Text>
      </Pressable>
      {value.touched && <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.restoreSaved', { bound: boundWord(bound) })} disabled={disabled}
        onPress={() => onChange(memoryTimeDraft(value.original))}>
        <Text style={s.backLinkText}>{tr('memories.restoreSaved', { bound: boundWord(bound) })}</Text>
      </Pressable>}
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function EditMemoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId, loading } = useSession();
  const target = useRef({ id, userId });
  target.current = { id, userId };
  const isTargetCurrent = useCallback(() => target.current.id === id && target.current.userId === userId, [id, userId]);
  if (!id) return <Redirect href="/memory/new" />;
  if (loading) return <View style={s.centered}><ActivityIndicator color={color.signal} /></View>;
  if (!userId) return (
    <View style={s.centered}>
      <Text style={s.errorText}>{tr('memories.signEditMemory')}</Text>
      <Pressable onPress={() => router.back()} style={s.backLink}><Text style={s.backLinkText}>{tr('common.goBack')}</Text></Pressable>
    </View>
  );
  return <OwnerMemoryEditor key={`${userId}:${id}`} id={id} ownerId={userId} isTargetCurrent={isTargetCurrent} />;
}

function OwnerMemoryEditor({ id, ownerId, isTargetCurrent }: {
  id: string; ownerId: string; isTargetCurrent: () => boolean;
}) {
  const insets = useSafeAreaInsets();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saveError, setSaveError] = useState('');

  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [startTime, setStartTime] = useState(() => memoryTimeDraft(null));
  const [endTime, setEndTime] = useState(() => memoryTimeDraft(null));
  const [visibility, setVisibility] = useState<MemoryVisibility>('friends_only');
  const [place, setPlace] = useState<Place | null>(null);
  const [placePickerOpen, setPlacePickerOpen] = useState(false); const [memoryType, setMemoryType] = useState<MemoryType | null>(null); const typeTouched = useRef(false); const placeTouched = useRef(false); // §4 / §9: sent only when the person changed them here

  // Track whether the place was intentionally cleared (null after load).
  // We need to send explicit nulls when the user clears an existing location.
  const originalHadLocation = useRef(false);
  const loadedBase = useRef<Memory | null>(null);
  const saveLock = useRef(false);
  const lifecycle = useRef<AbortController | null>(null);
  const [request, setRequest] = useState<MemoryOwnerRequest | null>(null);
  const lastSave = useRef<{ intent: string; operationId: string } | null>(null);

  // ── Load existing memory ────────────────────────────────────────────────────

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    let sessionId: string | null = null;
    const acceptsSession = (next: string | null) => {
      if (!next) return false;
      if (sessionId === null) sessionId = next;
      return sessionId === next;
    };
    const invalidateSession = () => {
      if (controller.signal.aborted || !isTargetCurrent()) return;
      controller.abort();
      setRequest(null); setTitle(''); setCaption(''); setPlace(null); setPlacePickerOpen(false);
      setStartTime(memoryTimeDraft(null)); setEndTime(memoryTimeDraft(null));
      setVisibility('friends_only'); setMemoryType(null); setSaveError(''); setSaving(false);
      lastSave.current = null; loadedBase.current = null;
      setLoadError(tr('memories.thisEditingSessionChangedReopenMemory')); setLoading(false);
    };
    const scope: MemoryOwnerRequest = { memoryId: id, ownerId, signal: controller.signal,
      isCurrent: () => !controller.signal.aborted && isTargetCurrent(), acceptsSession, invalidateSession };
    setRequest(scope);
    setLoading(true);
    setLoadError('');
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user.id !== ownerId
        || !acceptsSession(memoryOwnerSessionId(session.access_token))) invalidateSession();
    });
    (async () => {
      const result = await getMemory(id, scope);
      if (!scope.isCurrent()) return;
      setLoading(false);
      if (!result.ok) { setLoadError(errorCopy(result.message, tr('memories.thisMemoryCouldNotLoadedPleaseTry'))); return; }
      const m = result.memory;
      loadedBase.current = m;
      setTitle(m.title ?? '');
      setCaption(m.caption ?? '');
      setStartTime(memoryTimeDraft(m.startsAt)); setEndTime(memoryTimeDraft(m.endsAt));
      setVisibility(m.visibility as MemoryVisibility); setMemoryType(isMemoryType(m.memoryType) ? m.memoryType : null);
      const initialPlace = memoryToPlace(m);
      setPlace(initialPlace);
      originalHadLocation.current = initialPlace !== null;
    })();
    return () => { controller.abort(); subscription.unsubscribe(); };
  }, [id, ownerId, isTargetCurrent, attempt]);

  // ── Save ────────────────────────────────────────────────────────────────────

  const handleSave = useCallback(async () => {
    if (!request || !request.isCurrent() || request.signal.aborted || saveLock.current || !loadedBase.current) return;
    const startResult = memoryTimeValue(startTime, 'start');
    const endResult = memoryTimeValue(endTime, 'end');
    if (!startResult.ok) { setSaveError(startResult.message); return; }
    if (!endResult.ok) { setSaveError(endResult.message); return; }
    const nextStart = startResult.value === undefined ? startTime.original : startResult.value;
    const nextEnd = endResult.value === undefined ? endTime.original : endResult.value;
    if ((startTime.touched || endTime.touched) && nextStart !== null && nextEnd !== null
      && memoryTimeBefore(nextEnd, nextStart)) {
      setSaveError(tr('memories.endMustNotBeforeStartChangeClear')); return;
    }
    saveLock.current = true;
    setSaveError('');
    setSaving(true);

    try {
      // Derive location payload from the current place.
      // If the picker returned a full place, use placeToLocationFields.
      // If place is null and the memory originally had a location, send
      // explicit nulls so the backend clears the fields.
      const locationPayload = place
        ? placeToLocationFields(place)
        : originalHadLocation.current
          ? {
              locationCity: null as null,
              locationCountry: null as null,
              locationLat: null as null,
              locationLng: null as null,
              placeId: null as null,
              canonicalLocationId: null as null,
            }
          : {};

      const patch = memoryEditPatch(loadedBase.current, {
        ...(title !== (loadedBase.current.title ?? '') ? { title: title.trim() || null } : {}),
        ...(caption !== (loadedBase.current.caption ?? '') ? { caption: caption.trim() || null } : {}),
        visibility,
        ...(startResult.value !== undefined ? { startsAt: startResult.value } : {}),
        ...(endResult.value !== undefined ? { endsAt: endResult.value } : {}),
        ...(placeTouched.current ? locationPayload : {}), ...(typeTouched.current ? { memoryType } : {}), ...(placeTouched.current && place ? { placeDisplayNameAtOccurrence: occurrenceNameOfPick(place) } : {}), // a type is sent only when changed (the server refuses one while types are off); a place's name only with a NEWLY picked place
       });
      if (!patch) { router.back(); return; }
      const intent = JSON.stringify(patch);
      if (lastSave.current?.intent !== intent) lastSave.current = { intent, operationId: newMemoryOperationId('memory-edit') };
      const result = await updateMemory(id, { ...patch, operationId: lastSave.current.operationId }, request);
      if (!request.isCurrent() || request.signal.aborted) return;

      if (!result.ok) {
        setSaveError(errorCopy(result.message, tr('memories.yourChangesNotSavedPleaseTryAgain'), tr('memories.yourChangesCouldNotConfirmedCheck')));
        return;
      }

      router.back();
    } finally {
      if (request.isCurrent() && !request.signal.aborted) {
        setSaving(false);
        saveLock.current = false;
      }
    }
  }, [id, title, caption, visibility, place, memoryType, startTime, endTime, request]);

  const close = () => {
    lifecycle.current?.abort();
    setRequest(null);
    router.back();
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={[s.centered, { paddingTop: insets.top }]}>
        <ActivityIndicator color={color.signal} />
      </View>
    );
  }

  if (loadError) {
    return (
      <View style={[s.centered, { paddingTop: insets.top }]}>
        <Text style={s.errorText}>{loadError}</Text>
        <TryAgain onPress={() => setAttempt((n) => n + 1)} />
        <Pressable onPress={() => router.back()} style={s.backLink}>
          <Text style={s.backLinkText}>{tr('common.goBack')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: color.paper }}>
      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable onPress={close} hitSlop={8} style={s.headerClose} accessibilityLabel={tr('memories.closeEditor')}>
          <X size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('memories.editMemory')}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('common.save')}
          accessibilityState={{ busy: Boolean(saving) }}
          onPress={() => { void handleSave(); }}
          disabled={saving}
          testID="memory-edit-save-btn"
          style={[s.saveBtn, saving && s.saveBtnDisabled]}
        >
          {saving
            ? <ActivityIndicator size="small" color="#fff" />
            : <Text style={s.saveBtnText}>{tr('common.save')}</Text>}
        </Pressable>
      </View>

      <FormScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[s.body, { paddingBottom: insets.bottom + space.xxl }]}
        keyboardShouldPersistTaps="handled"
      >

        {/* Title */}
        <View style={s.section}>
          <Text style={s.sectionLabel}>{tr('common.title')}</Text>
          <TextInput
            style={s.input}
            placeholder={tr('memories.giveMemoryName')}
            placeholderTextColor={color.faint}
            value={title}
            editable={!saving}
            onChangeText={setTitle}
            maxLength={300}
            returnKeyType="next"
          />
        </View>

        {/* Caption */}
        <View style={s.section}>
          <Text style={s.sectionLabel}>{tr('memories.caption')}</Text>
          <TextInput
            style={[s.input, s.inputMultiline]}
            placeholder={tr('memories.whatMadeMomentSpecial')}
            placeholderTextColor={color.faint}
            value={caption}
            editable={!saving}
            onChangeText={setCaption}
            maxLength={2000}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
          />
        </View>

        {request && <MemoryNarrativeDraft request={request} disabled={saving} onUse={setCaption} />}
        {request && <WritingAssistControl key={request.memoryId} context="caption" fieldId={AI_WRITING_FIELD_IDS.caption}
          text={caption} disabled={saving} onInsert={setCaption} />}

        <View style={s.section}>
          <Text style={s.sectionLabel}>{tr('memories.whenItHappened')}</Text>
          <Text style={s.timeHelp}>{tr('memories.enterOnlyTimesKnowNothingChangesUntil')}</Text>
          <Text style={s.timeHelp}>{tr('memories.anOffsetNotPlaceTimeZoneThese')}</Text>
          <MemoryTimeInputs bound="start" value={startTime} onChange={setStartTime} disabled={saving} />
          <MemoryTimeInputs bound="end" value={endTime} onChange={setEndTime} disabled={saving} />
        </View>

        {/* §4 MemoryType (census H40) — shown only when the server accepts one */}
        <MemoryTypePicker value={memoryType} onChange={(next) => { typeTouched.current = true; setMemoryType(next); }} mode="edit" />

        {/* Location */}
        <View style={s.section}>
          <Text style={s.sectionLabel}>{tr('memories.location')}</Text>
          <View style={s.locationRow}>
            <Pressable style={s.locationValue}
              onPress={() => setPlacePickerOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={place ? tr('memories.location2', { displayName: shownPlace(place) }) : tr('memories.addALocation')}
              testID="memory-edit-location-row"
            >
              <MapPin size={16} color={place ? color.signal : color.mute} />
              <Text
                style={[s.locationText, !place && s.locationPlaceholder]}
                numberOfLines={1}
              >
                {place ? shownPlace(place) : tr('memories.addALocationOptional')}
              </Text>
              {!place && <ChevronDown size={16} color={color.mute} />}
            </Pressable>
            {place && (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.clearLocation')}
                onPress={() => {
                  placeTouched.current = true; setPlace(null);
                }}
                hitSlop={10}
                testID="memory-edit-location-clear"
              >
                <X size={16} color={color.mute} />
              </Pressable>
            )}
          </View>
        </View>

        {/* Visibility */}
        <View style={s.section}>
          <Text style={s.sectionLabel}>{tr('memories.whoCanSeeThis')}</Text>
          <View style={s.visGrid}>
            {VISIBILITY_OPTIONS.map((opt) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(visibility === opt.value) }}
                key={opt.value}
                style={[s.visOption, visibility === opt.value && s.visOptionActive]}
                onPress={() => setVisibility(opt.value)}
              >
                {opt.icon}
                <Text style={[s.visLabel, visibility === opt.value && s.visLabelActive]}>
                  {opt.label}
                </Text>
                <Text style={s.visDesc}>{opt.desc}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        {saveError ? <Text style={s.error}>{saveError}</Text> : null}

      </FormScrollView>

      <GlobalPlacePicker
        visible={placePickerOpen}
        onClose={() => setPlacePickerOpen(false)}
        onSelect={(p) => { placeTouched.current = true; setPlace(p); }}
        title={tr('memories.tagALocation')}
        mode="all"
        usedFor="memory"
      />
    </KeyboardSafeScrollView>
  );
}

const s = StyleSheet.create({
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: color.paper },
  errorText: { ...(t.body as object), color: color.signal, textAlign: 'center', marginHorizontal: space.xl },
  backLink: { marginTop: space.md },
  backLinkText: { ...(t.body as object), color: color.signal },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  headerClose: { width: 36, alignItems: 'flex-start' },
  headerTitle: { ...(t.bodyStrong as object), color: color.ink },
  saveBtn: {
    backgroundColor: color.signal,
    paddingHorizontal: space.md,
    paddingVertical: space.xs + 2,
    borderRadius: radius.pill,
    minWidth: 60,
    alignItems: 'center',
  },
  saveBtnDisabled: { opacity: 0.5 },
  saveBtnText: { ...(t.small as object), color: '#fff', fontWeight: '700' },

  body: { padding: space.lg, gap: space.xl },

  section: { gap: space.sm },
  sectionLabel: { ...(t.bodyStrong as object), color: color.ink },
  timeHelp: { ...(t.small as object), color: color.mute },

  input: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
    ...(t.body as object), lineHeight: undefined, minHeight: 44,
    color: color.ink,
    backgroundColor: color.paperRaised,
  },
  inputMultiline: { minHeight: 100 },

  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
    backgroundColor: color.paperRaised,
  },
  locationValue: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 },
  locationText: { ...(t.body as object), color: color.ink, flex: 1 },
  locationPlaceholder: { color: color.faint },

  visGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  visOption: {
    flex: 1,
    minWidth: '45%',
    alignItems: 'center',
    gap: 4,
    padding: space.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  visOptionActive: { borderColor: color.signal, backgroundColor: '#FFF0F3' },
  visLabel: { ...(t.small as object), color: color.ink, fontWeight: '700' },
  visLabelActive: { color: color.signal },
  visDesc: { fontSize: 10, color: color.mute, textAlign: 'center' },

  error: { ...(t.small as object), color: color.signal, textAlign: 'center' },
});

/** The end of the time that a sentence is about. The code's own 'start' and 'end' are not words for a person. */
function boundWord(bound: 'start' | 'end'): string {
  return bound === 'start' ? tr('memories.boundStart') : tr('memories.boundEnd');
}
