/**
 * HighlightLifetimePicker — §4's five lifetimes, offered at creation.
 *
 * Highlights/Memories Development Architecture Spec v1 §4 and §12.
 * Census H94–H98.
 *
 * ── THREE THINGS IT REFUSES TO DO ──────────────────────────────────────────
 *
 * 1. IT DOES NOT TYPE THE CLASSES INTO THE CLIENT. The five, their §12
 *    examples and §12's own sentence about what each one does all arrive from
 *    the server. A retyped list drifts from the spec silently and — the part
 *    that bites — offers PERMANENT on a deployment that cannot store it.
 *
 * 2. IT DOES NOT PRESELECT ONE. "No class" is a real state: the server writes
 *    no class when none is named, because nothing in §12 assigns hour
 *    boundaries to the classes and a default would be invented product policy
 *    wearing the spec's vocabulary. Preselecting DAY here would put that
 *    invention back one layer up.
 *
 * 3. IT DOES NOT HIDE WHAT IT CANNOT PROMISE. PERMANENT needs a nullable
 *    `expires_at` (migration 2975) and nullability is not probeable, so the
 *    server marks it `mayNotBeStorable` and this renders that. Offering it
 *    silently would produce a save that fails; hiding it would remove a choice
 *    that works on deployments where the migration HAS run.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { choice, field } from '../../components/ui/formKit.tsx';
import {
  fetchLifetimeClasses,
  type LifetimeClassesView,
  type HighlightLifetimeClass,
} from './lifetimeApi.ts'; import { webState } from '../../lib/spokenOnWeb.ts';

interface Props {
  value: HighlightLifetimeClass | null;
  onChange: (cls: HighlightLifetimeClass | null) => void;
  /** Injectable for tests; defaults to the real client. */
  load?: typeof fetchLifetimeClasses;
}

export function HighlightLifetimePicker({ value, onChange, load = fetchLifetimeClasses }: Props) {
  const [view, setView] = useState<LifetimeClassesView | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');

  useEffect(() => {
    let alive = true;
    void load().then((r) => {
      if (!alive) return;
      if (r.ok && r.data.deployed) { setView(r.data); setState('ready'); }
      else { setView(null); setState('unavailable'); }
    });
    return () => { alive = false; };
  }, [load]);

  // A deployment without migration 2723 cannot hold ANY class. Rendering
  // nothing is right here — this is an optional refinement on a create form,
  // not a failure worth interrupting somebody's post for.
  if (state === 'unavailable') return null;
  if (state === 'loading') {
    return <View style={s.field} testID="highlight-lifetime-loading"><ActivityIndicator accessible accessibilityLabel="Loading kinds of highlight" size="small" color={brand.ink} style={s.waiting} /></View>;
  }

  return (
    <View style={s.field} testID="highlight-lifetime-picker">
      <Text style={field.label}>Kind of highlight</Text>
      <View style={choice.row}>
        {(view?.classes ?? []).map((opt) => {
          const on = value === opt.cls;
          return (
            <Pressable
              key={opt.cls}
              // Pressing the selected one CLEARS it. "No class" has to be
              // reachable, or the first tap is irreversible.
              onPress={() => onChange(on ? null : opt.cls)}
              style={({ pressed }) => [choice.chip, on && choice.on, pressed && choice.pressed]}
              testID={`highlight-lifetime-${opt.cls}${on ? '-on' : '-off'}`}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }} {...webState({ selected: on }, 'radio')}
              accessibilityLabel={opt.example}
            >
              <Text style={[choice.text, on && choice.textOn]}>{opt.example}</Text>
            </Pressable>
          );
        })}
      </View>
      {value && (
        <Text style={field.hint} testID="highlight-lifetime-note">
          {view?.classes.find((c) => c.cls === value)?.defaultBehavior}
        </Text>
      )}
      {value && view?.classes.find((c) => c.cls === value)?.mayNotBeStorable && (
        <Text style={[field.hint, s.warn]} testID="highlight-lifetime-warning">
          Permanent highlights aren’t available everywhere yet. If this version can’t keep it
          forever, we’ll tell you instead of saving it with an expiry.
        </Text>
      )}
    </View>
  );
}

/** The parts of the form it stands in: its label, its chips and the distance between them. */
const s = StyleSheet.create({
  field: { gap: 10 },
  waiting: { alignSelf: 'flex-start' },
  /** Not quiet: it says that the choice may not be kept. */
  warn: { color: brand.ink, fontWeight: '600' },
});
