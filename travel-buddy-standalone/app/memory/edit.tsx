import { memoryEditPatch } from '../../src/services/memoryEditPatch.ts';
/**
 * Memory edit screen — /memory/edit?id=<uuid>
 *
 * Lets the owner change title, caption, visibility, location and explicit
 * start/end times. Navigates back to the detail screen on success.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { z } from 'zod';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { router, useLocalSearchParams, Redirect } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { ArrowLeft, CloudOff, Globe, Lock, LogIn, Plane, RotateCw, Users, UsersRound } from 'lucide-react-native';
import { brand } from '../../src/theme/brand';
import { FieldInput, field } from '../../src/components/ui/formKit.tsx';
import { AlbumClosed, AlbumEmpty } from '../../src/features/memories/album.tsx';
import { AudienceTiles, FormPart, PlaceField, type Audience } from '../../src/features/memories/albumForm.tsx';
import { album } from '../../src/features/memories/albumLook.ts';
import { BOOK_PAD, BookPage, BookWaiting } from '../../src/features/passport/book.tsx';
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
import { placeToLocationFields } from '../../src/lib/location/locationPayload'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { formatISODay } from '../../src/lib/dateTime/formatters.ts'; import { typedInstant } from '../../src/lib/planTime.ts';
import type { Place } from '../../src/lib/location/placeTypes'; import { MemoryTypePicker } from '../../src/features/memories/canonical/MemoryTypePicker.tsx'; import { isMemoryType, memoryPlaceLine, occurrenceNameOfPick, type MemoryType } from '../../src/features/memories/canonical/memoryCanonical.ts'; // H40/H71; on this line so no cited line moves

// ── Visibility options ────────────────────────────────────────────────────────

const VISIBILITY_OPTIONS: readonly Audience<MemoryVisibility>[] = [
  { value: 'public',       label: 'Public',    desc: 'Everyone',       icon: Globe },
  { value: 'friends_only', label: 'Friends',   desc: 'Mutual follows', icon: Users },
  { value: 'circle_only',  label: 'Circle',    desc: 'Your circle',    icon: UsersRound },
  { value: 'trip_crew',    label: 'Trip crew', desc: 'Trip members',   icon: Plane },
  { value: 'only_me',      label: 'Only me',   desc: 'Private draft',  icon: Lock },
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
  const day = formatISODay(draft.date, 'en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  return `${day} at ${draft.time.slice(0, 5)} (UTC${draft.offset === 'Z' ? '' : draft.offset})`;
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
    return { ok: false, message: `Enter a complete ${bound} date (like 2026-03-02), time (like 18:30) and the clock's difference from UTC (like +09:00), or choose Clear ${bound}.` };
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
  const label = bound === 'start' ? 'Start' : 'End';
  const phone = phoneOffset(value);
  return (
    <View style={s.time}>
      <Text style={album.strong}>{label} date and time</Text>
      {(value.cleared || (!value.original && !value.touched)) && <Text style={s.known}>{label} not set</Text>}
      {value.original !== null && <Text style={s.known}>Saved {bound}: {savedTimeText(value.original)}</Text>}
      <View style={s.one}>
        <Text style={field.hint}>Date: year-month-day, like 2026-03-02</Text>
        <FieldInput testID={`memory-${bound}-date`} accessibilityLabel={`${label} date, year-month-day`}
          value={value.date} placeholder="2026-03-02" editable={!disabled} autoCorrect={false} autoCapitalize="none"
          onChangeText={date => onChange({ ...value, date, touched: true, cleared: false })} />
      </View>
      <View style={s.one}>
        <Text style={field.hint}>Time: on the 24-hour clock, like 18:30</Text>
        <FieldInput testID={`memory-${bound}-time`} accessibilityLabel={`${label} time, 24-hour clock`}
          value={value.time} placeholder="18:30" editable={!disabled} autoCorrect={false} autoCapitalize="none"
          onChangeText={time => onChange({ ...value, time, touched: true, cleared: false })} />
      </View>
      <View style={s.one}>
        <Text style={field.hint}>The clock's difference from UTC, like +09:00 in Tokyo</Text>
        <FieldInput testID={`memory-${bound}-offset`} accessibilityLabel={`${label} difference from UTC`}
          value={value.offset} placeholder="+09:00" editable={!disabled} autoCorrect={false} autoCapitalize="none"
          onChangeText={offset => onChange({ ...value, offset, touched: true, cleared: false })} />
      </View>
      <View style={album.buttons}>
        {phone !== null && phone !== value.offset && <Pressable accessibilityRole="button" disabled={disabled} testID={`memory-${bound}-phone-clock`} style={small(disabled)}
          onPress={() => onChange({ ...value, offset: phone, touched: true, cleared: false })}>
          <Text style={album.buttonText}>Use this phone's clock (UTC{phone})</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${bound}`} disabled={disabled} style={small(disabled)}
          onPress={() => onChange({ ...value, date: '', time: '', offset: '', touched: true, cleared: true })}>
          <Text style={album.buttonText}>Clear {bound}</Text>
        </Pressable>
        {value.touched && <Pressable accessibilityRole="button" accessibilityLabel={`Restore saved ${bound}`} disabled={disabled} style={small(disabled)}
          onPress={() => onChange(memoryTimeDraft(value.original))}>
          <Text style={album.buttonText}>Restore saved {bound}</Text>
        </Pressable>}
      </View>
    </View>
  );
}

const small = (off: boolean) => ({ pressed }: { pressed: boolean }) => [album.button, album.small, album.soft, off && album.off, pressed && album.pressed];

// ── Screen ────────────────────────────────────────────────────────────────────

export default function EditMemoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId, loading } = useSession();
  const target = useRef({ id, userId });
  target.current = { id, userId };
  const isTargetCurrent = useCallback(() => target.current.id === id && target.current.userId === userId, [id, userId]);
  if (!id) return <Redirect href="/memory/new" />;
  if (loading) return <AlbumClosed><BookWaiting label="Loading this memory" rows={3} tall={0} /></AlbumClosed>;
  if (!userId) return (
    <AlbumClosed>
      <AlbumEmpty icon={LogIn} title="Sign in to edit this Memory." failed
        action={{ label: 'Go back', onPress: () => returnToPreviousScreen(`/memory/${encodeURIComponent(id)}`), icon: ArrowLeft }} />
    </AlbumClosed>
  );
  return <OwnerMemoryEditor key={`${userId}:${id}`} id={id} ownerId={userId} isTargetCurrent={isTargetCurrent} />;
}

function OwnerMemoryEditor({ id, ownerId, isTargetCurrent }: {
  id: string; ownerId: string; isTargetCurrent: () => boolean;
}) {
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
      setLoadError('This editing session changed. Reopen the Memory.'); setLoading(false);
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
      if (!result.ok) { setLoadError(errorCopy(result.message, 'This Memory could not be loaded. Please try again.')); return; }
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
      setSaveError('End must not be before start. Change or clear a time.'); return;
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
        setSaveError(errorCopy(result.message, 'Your changes were not saved. Please try again.', 'Your changes could not be confirmed. Check your connection and try again.'));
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
    returnToPreviousScreen(`/memory/${encodeURIComponent(id)}`);
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  const leave = () => returnToPreviousScreen(`/memory/${encodeURIComponent(id)}`);
  if (loading) {
    return <AlbumClosed name="Edit Memory" onBack={leave}><BookWaiting label="Loading this memory" rows={3} tall={0} /></AlbumClosed>;
  }

  if (loadError) {
    return (
      <AlbumClosed name="Edit Memory" onBack={leave}>
        <AlbumEmpty icon={CloudOff} title={loadError} failed action={{ label: 'Try again', onPress: () => setAttempt((n) => n + 1), icon: RotateCw }} />
      </AlbumClosed>
    );
  }

  return (
    <>
      <BookPage
        form
        name="Edit Memory"
        lead="As you" accent="lived it"
        onBack={close} backLabel="Close editor" closes
        foot={
          <>
            {saveError ? <Text style={[field.error, s.error]} accessibilityLiveRegion="polite">{saveError}</Text> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Save"
              accessibilityState={{ busy: Boolean(saving) }}
              onPress={() => { void handleSave(); }}
              disabled={saving}
              testID="memory-edit-save-btn"
              style={({ pressed }) => [album.button, album.main, s.save, pressed && album.pressed]}
            >
              {saving
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={album.buttonText}>Save</Text>}
            </Pressable>
          </>
        }
      >
        <View style={s.form}>
          {/* Title */}
          <FormPart label="Title">
            <FieldInput
              placeholder="Give this memory a name…" accessibilityLabel="Title"
              value={title}
              editable={!saving}
              onChangeText={setTitle}
              maxLength={300}
              returnKeyType="next"
              style={s.title}
            />
          </FormPart>

          {/* Caption */}
          <FormPart label="Caption">
            <FieldInput
              placeholder="What made this moment special?" accessibilityLabel="Caption"
              value={caption}
              editable={!saving}
              onChangeText={setCaption}
              maxLength={2000}
              multiline
              numberOfLines={4}
              textAlignVertical="top"
            />
            {request && <WritingAssistControl key={request.memoryId} context="caption" fieldId={AI_WRITING_FIELD_IDS.caption}
              text={caption} disabled={saving} onInsert={setCaption} />}
          </FormPart>
          {request && <MemoryNarrativeDraft request={request} disabled={saving} onUse={setCaption} />}

          {/* Location */}
          <FormPart label="Location">
            <PlaceField name={place ? place.displayName : null}
              onOpen={() => setPlacePickerOpen(true)} onClear={() => { placeTouched.current = true; setPlace(null); }}
              rowTestID="memory-edit-location-row" clearTestID="memory-edit-location-clear" />
          </FormPart>

          {/* Visibility */}
          <FormPart label="Who can see this?">
            <AudienceTiles options={VISIBILITY_OPTIONS} value={visibility} onChange={setVisibility} role="button" />
          </FormPart>

          {/* §4 MemoryType (census H40): shown only when the server accepts one */}
          <MemoryTypePicker value={memoryType} onChange={(next) => { typeTouched.current = true; setMemoryType(next); }} mode="edit" />

          <FormPart label="When it happened" large>
            <Text style={album.quiet}>Enter only times you know. Nothing changes until you choose Save. Clear removes a time; it does not replace it with today.</Text>
            <Text style={album.quiet}>Each time goes with the clock of the place where it happened. We do not guess that clock: say how far it is from UTC on that day.</Text>
            <MemoryTimeInputs bound="start" value={startTime} onChange={setStartTime} disabled={saving} />
            <MemoryTimeInputs bound="end" value={endTime} onChange={setEndTime} disabled={saving} />
          </FormPart>
        </View>
      </BookPage>

      <GlobalPlacePicker
        visible={placePickerOpen}
        onClose={() => setPlacePickerOpen(false)}
        onSelect={(p) => { placeTouched.current = true; setPlace(p); }}
        title="Tag a Location"
        mode="all"
        usedFor="memory"
      />
    </>
  );
}

const s = StyleSheet.create({
  form: { paddingHorizontal: BOOK_PAD, paddingTop: 28, gap: 32 },
  title: { minHeight: 62, fontSize: 19, fontWeight: '800', letterSpacing: -0.55 },
  time: { gap: 12, marginTop: 14 },
  one: { gap: 6 },
  known: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  error: { textAlign: 'center' },
  save: { minHeight: 58, borderRadius: 29 },
});
