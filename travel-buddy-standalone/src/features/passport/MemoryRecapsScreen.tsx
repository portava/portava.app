/**
 * MemoryRecapsScreen — Personal Recaps and "On this day" (§5, testing-mode
 * WP-12, flow COMP-F17).
 *
 * Reads GET /compass/me/on-this-day and GET /compass/me/recaps?kind=…. Both are
 * owner-only, rebuilt on every open (anything forgotten, hidden or deleted
 * since is not in them) and never publish anything.
 *
 * HONEST STATES, per card: loading; a failed request is an error with Try
 * again; `enabled: false` (the `memory_recaps` flag is off) says the feature is
 * not turned on — not "no memories"; sources the server could not read are
 * named; a recap that answered with nothing says so for its window.
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { MemoryCollection } from '../memories/social/MemoryCollection.tsx';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import { brand, displayText, voice } from '../../theme/brand.ts';
import { choice } from '../../components/ui/formKit.tsx';
import { BookPage, BookSection } from './book.tsx';
import {
  fetchRecap, fetchOnThisDay, SOURCE_LABELS,
  type RecapView, type OnThisDayView, type RecapRequest, type RecapItem, type MemorySurfaceResult,
} from '../../services/compassMemorySurfaces.ts';
import { MemoryLoading, MemoryError, UnavailableNotice, errorCopy, ms } from './memorySurfaceParts.tsx';

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: T };

function settle<T>(r: MemorySurfaceResult<T>): Load<T> {
  return r.ok ? { state: 'ready', data: r.data } : { state: 'error', message: errorCopy(r.error, r.message) };
}

const unavailableText = (sources: string[]) =>
  `Couldn't load ${sources.map((x) => SOURCE_LABELS[x] ?? x).join(', ')} right now, so this may be incomplete.`;

/** The recap windows offered: this month, this year, last year. */
function windows(now: Date): Array<{ key: string; label: string; req: RecapRequest }> {
  const y = now.getUTCFullYear();
  return [
    { key: 'month', label: 'This month', req: { kind: 'month', year: y, month: now.getUTCMonth() + 1 } },
    { key: 'year', label: 'This year', req: { kind: 'year', year: y } },
    { key: 'last-year', label: String(y - 1), req: { kind: 'year', year: y - 1 } },
  ];
}

function ItemRow({ item, years }: { item: RecapItem; /** The year stands above the title, as large as it can. */ years?: boolean }) {
  const year = item.occurredAt ? new Date(item.occurredAt).getUTCFullYear() : null;
  return (
    <View style={[s.item, years && s.itemTall]}>
      {years && year ? <Text style={s.year} maxFontSizeMultiplier={1.3}>{year}</Text> : null}
      <Text style={[s.itemTitle, years && s.itemTitleLarge]}>{item.title}</Text>
      {item.label || (year && !years) ? <Text style={ms.text}>{[item.label, years ? null : year].filter(Boolean).join(' · ')}</Text> : null}
      {item.isInferred ? <Text style={ms.inferred}>Inferred by Rumazi</Text> : null}
    </View>
  );
}

export function MemoryRecapsScreen({ now }: { now?: Date } = {}) {
  return <MemoryCollection page>{access => <RecapVisit key={now?.getTime()} access={access} initialDate={now} />}</MemoryCollection>;
}

function RecapVisit({ access, initialDate }: { access: MemoryDetailAccess; initialDate?: Date }) {
  const [now] = useState(() => initialDate ?? new Date());
  const options = windows(now);
  const [windowKey, setWindowKey] = useState(options[1]!.key);
  const [otd, setOtd] = useState<Load<OnThisDayView>>({ state: 'loading' });
  const [recap, setRecap] = useState<Load<RecapView>>({ state: 'loading' });
  const otdSeq = useRef(0);
  const recapSeq = useRef(0);

  const loadOnThisDay = useCallback(async () => {
    if (!access.isCurrent()) return;
    const mine = ++otdSeq.current;
    setOtd({ state: 'loading' });
    const r = await fetchOnThisDay(now, access);
    if (mine === otdSeq.current && access.isCurrent()) setOtd(settle(r));
  }, [access, now]);

  const loadRecap = useCallback(async (key: string) => {
    if (!access.isCurrent()) return;
    const mine = ++recapSeq.current;
    setRecap({ state: 'loading' });
    const w = windows(now).find(o => o.key === key) ?? windows(now)[1]!;
    const r = await fetchRecap(w.req, access);
    if (mine === recapSeq.current && access.isCurrent()) setRecap(settle(r));
  }, [access, now]);

  React.useEffect(() => {
    void loadOnThisDay();
    return () => { otdSeq.current += 1; };
  }, [loadOnThisDay]);
  React.useEffect(() => {
    void loadRecap(windowKey);
    return () => { recapSeq.current += 1; };
  }, [loadRecap, windowKey]);

  const choose = (key: string) => {
    if (key === windowKey || !access.isCurrent()) return;
    recapSeq.current += 1;
    setRecap({ state: 'loading' });
    setWindowKey(key);
  };

  const current = options.find((o) => o.key === windowKey) ?? options[1]!;

  return (
    <BookPage
      name="Recaps & On this day" lead="Time to look" accent="back"
      note="Private to you. Rebuilt every time you open it, and never posted anywhere."
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
    >
      <BookSection title="On this day" testID="otd-card">
        {otd.state === 'loading' ? <MemoryLoading label="Loading On this day" />
          : otd.state === 'error' ? <MemoryError testID="otd-error" title="Couldn't load On this day" message={otd.message} onRetry={loadOnThisDay} />
          : !otd.data.enabled ? <Text style={ms.text} testID="otd-disabled">{otd.data.notes[0] ?? 'On this day is not turned on yet.'}</Text>
          : (
            <>
              {otd.data.unavailable.length > 0 ? <UnavailableNotice testID="otd-partial" text={unavailableText(otd.data.unavailable)} onRetry={loadOnThisDay} /> : null}
              {otd.data.items.length === 0
                ? <Text style={ms.text} testID="otd-empty">Nothing from this day in earlier years{otd.data.unavailable.length > 0 ? ' that could be loaded' : ''}.</Text>
                : otd.data.items.map((i) => <ItemRow key={i.id} item={i} years />)}
            </>
          )}
      </BookSection>

      <BookSection title="Recap" testID="recap-card">
        <View style={s.windows}>
          {options.map((o) => (
            <Pressable key={o.key} onPress={() => choose(o.key)} style={({ pressed }) => [choice.chip, o.key === windowKey && choice.on, pressed && choice.pressed]} accessibilityRole="button" accessibilityState={{ selected: o.key === windowKey }} aria-pressed={o.key === windowKey} testID={`recap-window-${o.key}`}>
              <Text style={[choice.text, o.key === windowKey && choice.textOn]}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
        {recap.state === 'loading' ? <MemoryLoading label="Loading your recap" />
          : recap.state === 'error' ? <MemoryError testID="recap-error" title="Couldn't build your recap" message={recap.message} onRetry={() => void loadRecap(windowKey)} />
          : !recap.data.enabled ? <Text style={ms.text} testID="recap-disabled">{recap.data.notes[0] ?? 'Personal recaps are not turned on yet.'}</Text>
          : (
            <>
              {recap.data.unavailable.length > 0 ? <UnavailableNotice testID="recap-partial" text={unavailableText(recap.data.unavailable)} onRetry={() => void loadRecap(windowKey)} /> : null}
              {recap.data.sections.length === 0
                ? <Text style={ms.text} testID="recap-empty">No memories in {recap.data.windowLabel || current.label}{recap.data.unavailable.length > 0 ? ' that could be loaded' : ''}.</Text>
                : recap.data.sections.map((sec) => (
                  <View key={sec.group} style={s.section}>
                    <View style={s.sectionHead}>
                      <Text accessibilityRole="header" style={s.sectionName}>{sec.label}</Text>
                      <Text style={s.count} aria-hidden>{sec.items.length}</Text>
                    </View>
                    {sec.items.map((i) => <ItemRow key={i.id} item={i} />)}
                  </View>
                ))}
            </>
          )}
      </BookSection>
    </BookPage>
  );
}

const s = StyleSheet.create({
  windows: { ...choice.row, marginBottom: 16 },
  year: { ...displayText(88), color: brand.strong, marginLeft: -3, fontVariant: ['tabular-nums'] },
  item: { gap: 2, paddingVertical: 9 },
  itemTall: { paddingVertical: 14 },
  itemTitle: { ...voice.card, color: brand.ink },
  itemTitleLarge: { ...voice.section },
  section: { marginTop: 14 },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', gap: 10, marginBottom: 2 },
  sectionName: { ...voice.section, flexShrink: 1, color: brand.ink },
  count: { ...voice.section, color: brand.strong, fontVariant: ['tabular-nums'] },
});

export default MemoryRecapsScreen;
