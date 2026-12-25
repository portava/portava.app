import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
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
import { Button, Field, ui } from './controls.tsx'; import { errorCopy } from '../../lib/errorCopy.ts'; import { codeText, listComma, plainNumber, tr, sentenceGap } from '../../i18n/index.ts'; import { splitTyped } from '../../lib/typedList.ts'; import { toStore } from '../../lib/tripEventWords.ts';

type Props = { scope: Scope; zone?: string | null; onPublished: () => void };
const categories =
  'food culture nature adventure relaxation shopping nightlife art history family wellness architecture'.split( // i18n-ignore: codes for the server; written() shows them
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
      setNotice(tr('events.signSetEventPreferences'));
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
          setNotice(tr('events.yourPreviousStartingPlaceUnavailable'));
        setStart(c ? typedTimeFromSeconds(c.starts_s, zone) : EMPTY_TYPED_TIME);
        setEnd(c ? typedTimeFromSeconds(c.ends_s, zone) : EMPTY_TYPED_TIME);
        setCurrency(c?.currency ?? '');
        setBudget(c ? displayAmount(c.budget_minor, c.currency) : '');
        setParty(String(c?.party ?? 1));
        setMenuSize(String(c?.menu_size ?? 4));
        setShareAccess(c?.share_access===true);
        setRequirements((c?.requirements ?? []).join('\n'));
        setInterests(written(Object.keys(c?.interests ?? {})));
      })
      .catch(() => {
        if (active) setNotice(tr('events.couldNotLoadEventPreferences'));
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
      setNotice(data.origins.length ? '' : tr('events.noMatchingPlacesCity'));
    } catch {
      if (mounted.current && generation === searchGeneration.current)
        setNotice(tr('events.couldNotSearchPlacesTryAgain'));
    }
  }
  async function submit() {
    const identity = owner.current;
    if (!editor || !identity?.isCurrent() || busy.current) return;
    const c = editor.current;
    let terms;
    try {
      if (!origin) throw new Error(tr('events.chooseYourStartingPlace'));
      const now = Math.floor(Date.now() / 1000);
      const starts = start.date || start.time ? reviewedTimeSeconds(start, zone, 'start time', c?.starts_s) : now;
      const ends = reviewedTimeSeconds(end, zone, 'return deadline', c?.ends_s); // codes: the words for them are in tripLocalTime.ts
      if (ends <= Math.max(now, starts))
        throw new Error(tr('events.chooseReturnDeadlineAfterStartTimeFuture'));
      if (!/^\d+$/.test(plainNumber(party, 0)) || Number(plainNumber(party, 0)) < 1 || Number(plainNumber(party, 0)) > 32)
        throw new Error(tr('events.partySizeMustBetween132'));
      if (!/^[1-8]$/.test(plainNumber(menuSize, 0))) throw new Error(tr('events.chooseBetween18Suggestions'));
      const required = [
        ...new Set(
          requirements
            .split('\n')
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ];
      if (required.some((value) => value.length > 128) || required.length > 2048)
        throw new Error(tr('events.shortenListRequirements'));
      if (tripId && shareAccess && (!required.length || required.length>32))
        throw new Error(tr('events.enter132RequirementsTurnOffGroup'));
      const category = (typed: string) => toStore(typed.toLowerCase(), null, categories, codeText);
      const selected = splitTyped(interests, (one) => categories.includes(category(one)))
        .map(category)
        .filter(Boolean);
      if (selected.some((s) => !categories.includes(s)))
        throw new Error(tr('events.chooseInterestsFromCategoriesShown'));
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
        party: Number(plainNumber(party, 0)),
        menu_size: Number(plainNumber(menuSize, 0)),
        interests: weights,
        requirements: required,
        ...(tripId && shareAccess ? {share_access:true} : {}),
        hidden_ids: c?.hidden_ids ?? [],
      };
    } catch (e) {
      setNotice(errorCopy(e, tr('events.checkTheSessionDetails')));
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
        failure = errorCopy(e, tr('events.couldNotConfirmChange'));
      }
      const confirmed = await readEditor(scope, '', identity);
      if (!mounted.current || !identity.isCurrent()) return;
      if (confirmed.current?.id !== editor.nextCommand || (tripId && !!confirmed.current.share_access!==shareAccess)) {
        setEditor(null);
        setNotice(failure || tr('events.theSessionChangedReloadBeforeEditing'));
        return;
      }
      setOpen(false);
      setNotice(tr('events.eventPreferencesSaved'));
      onPublished();
    } catch {
      if (mounted.current) {
        setEditor(null);
        setNotice(tr('events.saveStatusUnavailableReloadCheckCurrent'));
      }
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  return (
    <View style={ui.card}>
      <Button
        label={open ? tr('events.closeEventPreferences') : tr('events.eventPreferences')}
        disabled={saving}
        onPress={() => setOpen(!open)}
      />
      {open && editor && (
        <View style={{ gap: 8 }} pointerEvents={saving ? 'none' : 'auto'}>
          <Text style={ui.title}>{scope.city}</Text>
          <Field label={tr('events.findAStartingPlace')} value={search} change={setSearch} />
          <Button label={tr('events.searchPlaces')} onPress={findOrigins} />
          {choices.map((p) => (
            <Button key={p.id} selected={origin?.id === p.id} label={p.name} onPress={() => setOrigin(p)} />
          ))}
          {origin && <Text style={ui.label}>{tr('events.startingFrom', { name: origin.name })}</Text>}
          <ZonedTimeField
            label={tr('events.start')}
            zone={zone}
            zoneNote={`${sentenceGap()}${tripZone ? tr('events.tripTimeNote') : tr('events.phoneTimeNote')}`}
            value={start}
            onChange={setStart}
            testID="event-menu-start"
          />
          {!start.date && !start.time && <Text style={ui.note}>{tr('events.startsNow')}</Text>}
          <ZonedTimeField
            label={tr('events.returnBy')}
            zone={zone}
            zoneNote={`${sentenceGap()}${tripZone ? tr('events.tripTimeNote') : tr('events.phoneTimeNote')}`}
            value={end}
            onChange={setEnd}
            testID="event-menu-end"
          />
          <Field label={tr('events.partySize')} value={party} change={setParty} numeric />
          <Field label={tr('events.currencyCode')} value={currency} change={(v) => setCurrency(v.trim().toUpperCase())} />
          <Field label={tr('events.totalBudgetIncludingTravel')} value={budget} change={setBudget} numeric />
          <Field label={tr('events.numberOfSuggestions')} value={menuSize} change={setMenuSize} numeric />
          <Field
            label={tr('events.requirementsOnePerLine')}
            value={requirements}
            change={setRequirements}
            multiline
          />
          {tripId && <>
            <Button label={tr('events.useMyRequirementsGroupSuggestions')} selected={shareAccess}
              disabled={saving} onPress={()=>setShareAccess(value=>!value)}/>
            <Text style={ui.note}>{shareAccess ? tr('events.onSessionOnlyFitShownGroupSave') : tr('events.offSessionOnlyFitShownGroupSave')}</Text>
          </>}
          <Field label={tr('events.interestsOptional')} value={interests} change={setInterests} />
          <Text style={ui.note}>{written(categories)}</Text>
          <Button label={tr('events.saveEventPreferences')} onPress={submit} disabled={saving} />
        </View>
      )}
      {open && !editor && !notice && <Text style={ui.note}>{tr('events.loadingEventPreferences')}</Text>}
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={ui.label}>
          {notice}
        </Text>
      )}
      {open && !editor && !!notice && (
        <Button label={tr('events.reloadEventPreferences')} onPress={() => setReload((v) => v + 1)} />
      )}
    </View>
  );
}

/** Interests as a list in the reader's language, the way the field takes them. */
const written = (codes: string[]) => codes.map(codeText).join(listComma());
