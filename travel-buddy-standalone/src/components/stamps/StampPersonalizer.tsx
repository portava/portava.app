import React, { useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Paintbrush } from 'lucide-react-native';
import { cityDesign } from '../../lib/cityStamps/catalog.ts';
import { activities, cleanDistrict, cleanInscription, detailKeys, details, isPrintDate, lights, nearby, original, type StampStyle } from '../../lib/cityStamps/personal.ts';
import { decorate, useStampStyle } from '../../hooks/useStampStyle.ts';
import { dot, space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { choice, FieldInput } from '../ui/formKit.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';
import { StampArtwork, type StampArtworkProps } from '../StampArtwork.tsx';

export function OwnerStampArtwork(props: StampArtworkProps) {
  const { stamp } = useStampStyle(props.stamp, true);
  return <StampArtwork plate {...props} stamp={stamp} />;
}

type Props = StampArtworkProps & { isOwner: boolean; neighborhood?: string | null };

/** The stamp of a detail view and, for its owner, the way to design it. Made for the ink that a stamp lies on there. */
export function StampPersonalizer({ isOwner, neighborhood, ...props }: Props) {
  const local = useStampStyle(props.stamp, isOwner, true);
  if (!local.key) return <StampArtwork plate {...props} />;
  return <Editor key={local.key} artwork={props} local={local} neighborhood={neighborhood} />;
}

const swatches = { original: '#CCC7BA', dawn: '#FCADA2', day: '#45BFD7', sunset: '#F48930', night: '#5356AF' };

function Editor({ artwork, local, neighborhood }: {
  artwork: StampArtworkProps;
  local: ReturnType<typeof useStampStyle>;
  neighborhood?: string | null;
}) {
  const [draft, setDraft] = useState<StampStyle | null>(null);
  const [editingVersion, setEditingVersion] = useState(0);
  const [notice, setNotice] = useState('');
  const city = cityDesign(artwork.stamp)!.city;
  const busy = local.status === 'saving';
  const areas = nearby(city);
  const suggestions = [...new Set([cleanDistrict(neighborhood ?? ''), ...areas.map(a => a.name)].filter(Boolean))];
  const area = areas.find(a => a.name.toUpperCase() === draft?.district.trim().toUpperCase());

  async function finish(value: StampStyle | null) {
    setNotice('');
    if (value) {
      value = { ...value };
      if (value.date && !isPrintDate(value.date)) { setNotice('Enter a date like 2026-09-14 or leave it blank.'); return; }
      if (value.inscription) value.inscription = cleanInscription(value.inscription);
      if (!value.inscription) delete value.inscription;
      if (!value.date) delete value.date;
    }
    const result = await local.save(value, editingVersion);
    if (result === 'saved') {
      setDraft(null);
      setNotice(value ? 'Saved to your account.' : 'Original stamp restored.');
    } else if (result === 'conflict') {
      setDraft(null);
      setNotice('This stamp changed on another device. Review the latest version before editing again.');
    } else setNotice('Couldn’t confirm the save. Check your connection and try again.');
  }

  function choices<K extends 'light' | 'activity'>(field: K, labels: Record<StampStyle[K], string>) {
    if (!draft) return null;
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        style={s.scroll} contentContainerStyle={s.row}>
        {(Object.keys(labels) as StampStyle[K][]).map(value => {
          const selected = draft[field] === value;
          return (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected, disabled: busy }} {...webState({ selected }, 'radio')}
              disabled={busy} style={({ pressed }) => [choice.chip, selected && choice.on, pressed && choice.pressed]}
              onPress={() => setDraft({ ...draft, [field]: value })}>
              {field === 'light' && <View style={[s.dot, { backgroundColor: swatches[value as StampStyle['light']] }]} />}
              <Text style={[choice.text, selected && choice.textOn]}>{labels[value]}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    );
  }

  return (
    <View style={s.root}>
      <StampArtwork {...artwork} stamp={draft ? decorate(artwork.stamp, draft) : local.stamp} />
      {notice && <Text accessibilityRole="alert" style={s.word}>{notice}</Text>}
      {local.legacy && !draft && <Text style={s.word}>Saved only on this device. Edit and save to sync this design.</Text>}
      {!draft ? (
          <Pressable accessibilityRole="button" disabled={local.status !== 'ready'} style={({ pressed }) => [s.open, pressed && choice.pressed]}
            onPress={() => { setEditingVersion(local.version); setDraft(local.style ?? original); setNotice(''); }}>
            <Paintbrush size={18} strokeWidth={2.3} color={brand.accent} />
            <Text style={s.openText}>{local.style ? 'Edit stamp style' : 'Personalize stamp'}</Text>
          </Pressable>
        ) : (
          <View style={s.panel}>
            <Text style={s.note}>Saved designs sync to your account. Anyone who can see this stamp can see your design, including the neighborhood.</Text>
            <Text style={s.heading}>Light</Text>
            {choices('light', lights)}
            <Text style={s.heading}>Place or activity</Text>
            {choices('activity', activities)}
            <Text style={s.heading}>Neighborhood</Text>
            <FieldInput accessibilityLabel="Neighborhood on stamp" placeholder="Optional neighborhood" maxLength={22}
              editable={!busy} autoCapitalize="words" autoCorrect={false}
              value={draft.district} returnKeyType="done" clearButtonMode="while-editing"
              onChangeText={district => setDraft({ ...draft, district })} />
            {suggestions.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                style={s.scroll} contentContainerStyle={s.row}>
                {suggestions.map(name => {
                  const selected = draft.district.toUpperCase() === name.toUpperCase();
                  return (
                    <Pressable key={name} accessibilityRole="button" disabled={busy}
                      accessibilityState={{ selected }} {...webState({ selected })} style={({ pressed }) => [choice.chip, selected && choice.on, pressed && choice.pressed]}
                      onPress={() => setDraft({ ...draft, district: selected ? '' : name })}>
                      <Text style={[choice.text, selected && choice.textOn]}>{name}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
            {area && <Text style={s.note}>{area.name} · {area.subject}</Text>}
            {detailKeys.map(field => (
              <View key={field} style={s.group}>
                <Text style={s.heading}>{{ season: 'Season', weather: 'Weather', trip: 'Travel party', occasion: 'Occasion', culture: 'Local culture', edition: 'Visit edition' }[field]}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.scroll} contentContainerStyle={s.row}>
                  {Object.entries(details[field]).map(([key,label]) => {
                    const selected = draft[field] === key;
                    return <Pressable key={key} disabled={busy} accessibilityRole="button" accessibilityState={{ selected }} {...webState({ selected })}
                      style={({ pressed }) => [choice.chip, selected && choice.on, pressed && choice.pressed]} onPress={() => {
                        const next = { ...draft };
                        if (selected) delete next[field];
                        else Object.assign(next,{[field]:key});
                        setDraft(next);
                      }}>
                      <Text style={[choice.text, selected && choice.textOn]}>{label}</Text>
                    </Pressable>;
                  })}
                </ScrollView>
              </View>
            ))}
            <Text style={s.heading}>Inscription</Text>
            <FieldInput editable={!busy} maxLength={26} value={draft.inscription ?? ''} placeholder="A few words to remember" accessibilityLabel="Stamp inscription"
              onChangeText={inscription=>setDraft({...draft,inscription})} />
            <FieldInput editable={!busy} maxLength={10} value={draft.date ?? ''} placeholder="Travel date · YYYY-MM-DD" accessibilityLabel="Travel date"
              onChangeText={date=>setDraft({...draft,date})} />
            <Text style={s.note}>Anyone who can see this stamp can read these details. Your visit edition and travel date do not change the earned date.</Text>
            <View style={s.proof} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><StampArtwork {...artwork} size={162} stamp={decorate(artwork.stamp,draft)} /></View>
            <View style={s.actions}>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.button, pressed && choice.pressed]} disabled={busy} onPress={() => { setDraft(null); setNotice(''); }}>
                <Text style={s.buttonText}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.button, s.save, pressed && choice.pressed]} disabled={busy}
                onPress={() => finish(draft)}>
                <Text style={s.buttonText}>{busy ? 'Saving…' : 'Save style'}</Text>
              </Pressable>
            </View>
            {local.style && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.reset, pressed && choice.pressed]} disabled={busy} onPress={() => finish(null)}>
                <Text style={s.buttonText}>Restore original stamp</Text>
              </Pressable>
            )}
          </View>
        )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { width: '100%', alignItems: 'center', gap: space.lg },
  open: {
    minHeight: 48, marginTop: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    borderRadius: 24, backgroundColor: brand.inkLine, paddingHorizontal: 20, paddingVertical: 12,
  },
  openText: { ...voice.button, color: brand.paper },
  /** What it has to say right on the ink. */
  word: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: '#E4E4E8', textAlign: 'center', maxWidth: 420 },
  panel: { width: '100%', backgroundColor: brand.paper, borderRadius: corner.card, padding: 18, gap: space.md, marginTop: 14 },
  group: { gap: space.sm },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink, marginTop: space.sm },
  note: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
  // The rows run to the edge of the panel, so that one sees there is more.
  scroll: { flexGrow: 0, marginHorizontal: -18 },
  row: { gap: space.sm, paddingHorizontal: 18 },
  dot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2 },
  proof: { alignItems: 'center', paddingVertical: space.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: space.sm },
  button: { flexGrow: 1, flexBasis: 120, minHeight: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 14 },
  save: { backgroundColor: brand.orange },
  buttonText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  reset: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
});
