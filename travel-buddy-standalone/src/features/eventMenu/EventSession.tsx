import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { ZonedTimeField } from '../trips/shared/ZonedTimeField.tsx';
import {
  EMPTY_TYPED_TIME,
  reviewedTimeSeconds,
  typedTimeFromSeconds,
  type TypedTime,
} from '../trips/shared/tripLocalTime.ts';
import {
  captureMessagingOwnerRequest,
  type MessagingOwnerRequest,
} from '../../services/messagingOwnerRequest.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import {
  displayAmount,
  minorAmount,
  readEditor,
  saveSession,
  type Editor,
  type Origin,
  type Scope,
} from './api.ts';
import { Button, Field, ui } from './controls.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

type Props = { scope: Scope; zone?: string | null; onPublished: () => void };
const categories =
  'food culture nature adventure relaxation shopping nightlife art history family wellness architecture'.split(
    ' ',
  );
export function EventSession(props: Props) {
  const epoch = useInputAccountEpoch();
  const { scope } = props;
  return <SessionForm key={JSON.stringify([epoch, scope, props.zone])} {...props} />;
}
function SessionForm({ scope, zone: tripZone, onPublished }: Props) {
  const zone = tripZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [open, setOpen] = useState(false),
    [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null),
    [choices, setChoices] = useState<Origin[]>([]);
  const [origin, setOrigin] = useState<Origin | null>(null),
    [search, setSearch] = useState('');
  const [budget, setBudget] = useState(''),
    [currency, setCurrency] = useState(''),
    [party, setParty] = useState('1');
  const [menuSize, setMenuSize] = useState('4'),
    [requirements, setRequirements] = useState('');
  const [shareAccess,setShareAccess] = useState(false);
  const [start, setStart] = useState(EMPTY_TYPED_TIME),
    [end, setEnd] = useState(EMPTY_TYPED_TIME);
  const [interests, setInterests] = useState(''),
    [saving, setSaving] = useState(false),
    [notice, setNotice] = useState('');
  const owner = useRef<MessagingOwnerRequest | null>(null),
    busy = useRef(false),
    mounted = useRef(true);
  const searchGeneration = useRef(0);
  const tripId = scope.surface === 'trip_planning' ? scope.tripId : null;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    let active = true;
    const identity = captureMessagingOwnerRequest();
    owner.current = identity;
    setEditor(null);
    setChoices([]);
    setSearch('');
    setNotice('');
    if (!identity) {
      setNotice('Sign in to set event preferences.');
      return;
    }
    readEditor(scope, '', identity)
      .then((data) => {
        if (!active || !identity.isCurrent()) return;
        setEditor(data);
        setChoices(data.origins);
        const c = data.current;
        setOrigin(c?.origin_name ? { id: c.origin, name: c.origin_name } : null);
        if (c && !c.origin_name)
          setNotice('Your previous starting place is unavailable. Choose another place.');
        setStart(c ? typedTimeFromSeconds(c.starts_s, zone) : EMPTY_TYPED_TIME);
        setEnd(c ? typedTimeFromSeconds(c.ends_s, zone) : EMPTY_TYPED_TIME);
        setCurrency(c?.currency ?? '');
        setBudget(c ? displayAmount(c.budget_minor, c.currency) : '');
        setParty(String(c?.party ?? 1));
        setMenuSize(String(c?.menu_size ?? 4));
        setShareAccess(c?.share_access===true);
        setRequirements((c?.requirements ?? []).join('\n'));
        setInterests(Object.keys(c?.interests ?? {}).join(', '));
      })
      .catch(() => {
        if (active) setNotice('Could not load event preferences.');
      });
    return () => {
      active = false;
      searchGeneration.current++;
    };
  }, [open, reload, scope.surface, scope.city, tripId, zone]);
  async function findOrigins() {
    const identity = owner.current;
    if (!identity?.isCurrent()) return;
    const generation = ++searchGeneration.current;
    try {
      const data = await readEditor(scope, search, identity);
      if (!mounted.current || generation !== searchGeneration.current || !identity.isCurrent()) return;
      setChoices(data.origins);
      setNotice(data.origins.length ? '' : 'No matching places in this city.');
    } catch {
      if (mounted.current && generation === searchGeneration.current)
        setNotice('Could not search places. Try again.');
    }
  }
  async function submit() {
    const identity = owner.current;
    if (!editor || !identity?.isCurrent() || busy.current) return;
    const c = editor.current;
    let terms;
    try {
      if (!origin) throw new Error('Choose your starting place.');
      const now = Math.floor(Date.now() / 1000);
      const starts = start.date || start.time ? reviewedTimeSeconds(start, zone, 'start time', c?.starts_s) : now;
      const ends = reviewedTimeSeconds(end, zone, 'return deadline', c?.ends_s);
      if (ends <= Math.max(now, starts))
        throw new Error('Choose a return deadline after the start time and in the future.');
      if (!/^\d+$/.test(party) || Number(party) < 1 || Number(party) > 32)
        throw new Error('Party size must be between 1 and 32.');
      if (!/^[1-8]$/.test(menuSize)) throw new Error('Choose between 1 and 8 suggestions.');
      const required = [
        ...new Set(
          requirements
            .split('\n')
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ];
      if (required.some((value) => value.length > 128) || required.length > 2048)
        throw new Error('Shorten the list of requirements.');
      if (tripId && shareAccess && (!required.length || required.length>32))
        throw new Error('Enter 1 to 32 requirements or turn off group use.');
      const selected = interests
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (selected.some((s) => !categories.includes(s)))
        throw new Error('Choose interests from the categories shown.');
      const weights = Object.fromEntries(selected.map((key) => [key, c?.interests[key] ?? 10000]));
      terms = {
        replaces: c?.id ?? null,
        session: c?.session_id ?? editor.nextCommand,
        city: scope.city,
        origin: origin.id,
        starts_s: starts,
        ends_s: ends,
        until_s: c && c.until_s < c.ends_s ? Math.min(c.until_s, ends) : ends,
        budget_minor: minorAmount(budget, currency),
        currency,
        party: Number(party),
        menu_size: Number(menuSize),
        interests: weights,
        requirements: required,
        ...(tripId && shareAccess ? {share_access:true} : {}),
        hidden_ids: c?.hidden_ids ?? [],
      };
    } catch (e) {
      setNotice(errorCopy(e, 'Check the session details.'));
      return;
    }
    busy.current = true;
    setSaving(true);
    setNotice('');
    try {
      let failure = '';
      try {
        await saveSession(scope, editor.nextCommand, terms, identity);
      } catch (e) {
        failure = errorCopy(e, 'Could not confirm the change.');
      }
      const confirmed = await readEditor(scope, '', identity);
      if (!mounted.current || !identity.isCurrent()) return;
      if (confirmed.current?.id !== editor.nextCommand || (tripId && !!confirmed.current.share_access!==shareAccess)) {
        setEditor(null);
        setNotice(failure || 'The session changed. Reload before editing.');
        return;
      }
      setOpen(false);
      setNotice('Event preferences saved.');
      onPublished();
    } catch {
      if (mounted.current) {
        setEditor(null);
        setNotice('Save status unavailable. Reload to check the current session.');
      }
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={open ? 'Close event preferences' : 'Event preferences'}
        accessibilityState={{ expanded: open, disabled: saving }} {...webState({ expanded: open })}
        style={({ pressed }) => [preferences.row, open && preferences.rowOpen, pressed && preferences.pressed]}
        disabled={saving}
        onPress={() => setOpen(!open)}
      >
        <SlidersHorizontal color={brand.ink} size={20} strokeWidth={2.2} />
        <Text style={preferences.label}>{open ? 'Close event preferences' : 'Event preferences'}</Text>
        {open ? <ChevronUp color={brand.ink} size={20} strokeWidth={2.2} /> : <ChevronDown color={brand.ink} size={20} strokeWidth={2.2} />}
      </Pressable>
      {(open || !!notice) && (
        <View style={ui.card}>
          {open && editor && (
            <View style={{ gap: 8 }} pointerEvents={saving ? 'none' : 'auto'}>
              <Text style={ui.title}>{scope.city}</Text>
              <Field label="Find a starting place" value={search} change={setSearch} />
              <Button label="Search places" onPress={findOrigins} />
              {choices.map((p) => (
                <Button key={p.id} selected={origin?.id === p.id} label={p.name} onPress={() => setOrigin(p)} />
              ))}
              {origin && <Text style={ui.label}>Starting from {origin.name}</Text>}
              <ZonedTimeField onSoft
                label="Start"
                zone={zone}
                zoneNote={tripZone ? ' (trip time)' : ' (phone time)'}
                value={start}
                onChange={setStart}
                testID="event-menu-start"
              />
              {!start.date && !start.time && <Text style={ui.note}>Starts now</Text>}
              <ZonedTimeField onSoft
                label="Return by"
                zone={zone}
                zoneNote={tripZone ? ' (trip time)' : ' (phone time)'}
                value={end}
                onChange={setEnd}
                testID="event-menu-end"
              />
              <Field label="Party size" value={party} change={setParty} numeric />
              <Field label="Currency code" value={currency} change={(v) => setCurrency(v.trim().toUpperCase())} />
              <Field label="Total budget including travel" value={budget} change={setBudget} numeric />
              <Field label="Number of suggestions" value={menuSize} change={setMenuSize} numeric />
              <Field
                label="Requirements (one per line)"
                value={requirements}
                change={setRequirements}
                multiline
              />
              {tripId && <>
                <Button label="Use my requirements for group suggestions" selected={shareAccess}
                  disabled={saving} onPress={()=>setShareAccess(value=>!value)}/>
                <Text style={ui.note}>{shareAccess?'On':'Off'} for this session. Only the fit is shown to the group. Save to apply or withdraw.</Text>
              </>}
              <Field label="Interests (optional)" value={interests} change={setInterests} />
              <Text style={ui.note}>{categories.join(', ')}</Text>
              <Button label="Save event preferences" onPress={submit} disabled={saving} />
            </View>
          )}
          {open && !editor && !notice && <Text style={ui.note}>Loading event preferences…</Text>}
          {!!notice && (
            <Text accessibilityLiveRegion="polite" style={ui.label}>
              {notice}
            </Text>
          )}
          {open && !editor && !!notice && (
            <Button label="Reload event preferences" onPress={() => setReload((v) => v + 1)} />
          )}
        </View>
      )}
    </View>
  );
}

const preferences = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderRadius: 28, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.soft },
  rowOpen: { marginBottom: 10 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  label: { ...voice.button, flex: 1, color: brand.ink },
});
