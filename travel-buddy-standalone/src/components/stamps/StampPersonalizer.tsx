import React, { useState } from 'react';
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet } from 'react-native';
import { cityDesign } from '../../lib/cityStamps/catalog.ts';
import { activities, cleanDistrict, cleanInscription, detailKeys, details, isPrintDate, lights, nearby, original, type StampStyle } from '../../lib/cityStamps/personal.ts';
import { decorate, useStampStyle } from '../../hooks/useStampStyle.ts';
import { color, dot, radius, space } from '../../theme/tokens.ts';
import { StampArtwork, type StampArtworkProps } from '../StampArtwork.tsx';

export function OwnerStampArtwork(props: StampArtworkProps) {
  const { stamp } = useStampStyle(props.stamp, true);
  return <StampArtwork {...props} stamp={stamp} />;
}

type Props = StampArtworkProps & { isOwner: boolean; neighborhood?: string | null };

export function StampPersonalizer({ isOwner, neighborhood, ...props }: Props) {
  const local = useStampStyle(props.stamp, isOwner, true);
  if (!local.key) return <StampArtwork {...props} />;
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
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected, disabled: busy }}
              disabled={busy} style={[s.choice, selected && s.active]}
              onPress={() => setDraft({ ...draft, [field]: value })}>
              {field === 'light' && <View style={[s.dot, { backgroundColor: swatches[value as StampStyle['light']] }]} />}
              <Text style={[s.text, selected && s.inverse]}>{labels[value]}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    );
  }

  return (
    <View style={s.root}>
      <StampArtwork {...artwork} stamp={draft ? decorate(artwork.stamp, draft) : local.stamp} />
      {notice && <Text accessibilityRole="alert" style={s.note}>{notice}</Text>}
      {local.legacy && !draft && <Text style={s.note}>Saved only on this device. Edit and save to sync this design.</Text>}
      {!draft ? (
          <Pressable accessibilityRole="button" disabled={local.status !== 'ready'} style={s.choice}
            onPress={() => { setEditingVersion(local.version); setDraft(local.style ?? original); setNotice(''); }}>
            <Text style={s.text}>{local.style ? 'Edit stamp style' : 'Personalize stamp'}</Text>
          </Pressable>
        ) : (
          <View style={s.panel}>
            <Text style={s.note}>Saved designs sync to your account. Anyone who can see this stamp can see your design, including the neighborhood.</Text>
            <Text style={s.heading}>Light</Text>
            {choices('light', lights)}
            <Text style={s.heading}>Place or activity</Text>
            {choices('activity', activities)}
            <Text style={s.heading}>Neighborhood</Text>
            <TextInput accessibilityLabel="Neighborhood on stamp" placeholder="Optional neighborhood" maxLength={22}
              placeholderTextColor={color.mute} editable={!busy} autoCapitalize="words" autoCorrect={false}
              value={draft.district} style={s.field} returnKeyType="done" clearButtonMode="while-editing"
              onChangeText={district => setDraft({ ...draft, district })} />
            {suggestions.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                style={s.scroll} contentContainerStyle={s.row}>
                {suggestions.map(name => {
                  const selected = draft.district.toUpperCase() === name.toUpperCase();
                  return (
                    <Pressable key={name} accessibilityRole="button" disabled={busy}
                      accessibilityState={{ selected }} style={[s.choice, selected && s.active]}
                      onPress={() => setDraft({ ...draft, district: selected ? '' : name })}>
                      <Text style={[s.text, selected && s.inverse]}>{name}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
            {area && <Text style={s.note}>{area.name} · {area.subject}</Text>}
            {detailKeys.map(field => (
              <View key={field} style={{gap: space.xs}}>
                <Text style={s.heading}>{{ season: 'Season', weather: 'Weather', trip: 'Travel party', occasion: 'Occasion', culture: 'Local culture', edition: 'Visit edition' }[field]}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.scroll} contentContainerStyle={s.row}>
                  {Object.entries(details[field]).map(([key,label]) => {
                    const selected = draft[field] === key;
                    return <Pressable key={key} disabled={busy} accessibilityRole="button" accessibilityState={{ selected }}
                      style={[s.choice,selected && s.active]} onPress={() => {
                        const next = { ...draft };
                        if (selected) delete next[field];
                        else Object.assign(next,{[field]:key});
                        setDraft(next);
                      }}>
                      <Text style={[s.text,selected && s.inverse]}>{label}</Text>
                    </Pressable>;
                  })}
                </ScrollView>
              </View>
            ))}
            <Text style={s.heading}>Inscription</Text>
            <TextInput style={s.field} editable={!busy} maxLength={26} value={draft.inscription ?? ''} placeholder="A few words to remember" accessibilityLabel="Stamp inscription"
              onChangeText={inscription=>setDraft({...draft,inscription})} />
            <TextInput style={s.field} editable={!busy} maxLength={10} value={draft.date ?? ''} placeholder="Travel date · YYYY-MM-DD" accessibilityLabel="Travel date"
              onChangeText={date=>setDraft({...draft,date})} />
            <Text style={s.note}>Anyone who can see this stamp can read these details. Your visit edition and travel date do not change the earned date.</Text>
            <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><StampArtwork {...artwork} size={162} stamp={decorate(artwork.stamp,draft)} /></View>
            <View style={s.actions}>
              <Pressable accessibilityRole="button" style={s.choice} disabled={busy} onPress={() => { setDraft(null); setNotice(''); }}>
                <Text style={s.text}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={[s.choice, s.active]} disabled={busy}
                onPress={() => finish(draft)}>
                <Text style={[s.text, s.inverse]}>{busy ? 'Saving…' : 'Save style'}</Text>
              </Pressable>
            </View>
            {local.style && (
              <Pressable accessibilityRole="button" style={s.reset} disabled={busy} onPress={() => finish(null)}>
                <Text style={s.text}>Restore original stamp</Text>
              </Pressable>
            )}
          </View>
        )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { width: '100%', alignItems: 'center', gap: space.sm },
  panel: { width: '100%', backgroundColor: color.paper, borderRadius: radius.lg, padding: space.md, gap: space.sm },
  heading: { fontSize: 14, fontWeight: '700', color: color.ink, marginTop: space.xs },
  note: { fontSize: 13, lineHeight: 18, color: color.mute },
  scroll: { flexGrow: 0 },
  row: { gap: space.xs },
  choice: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 7, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1,
    borderColor: color.haze, backgroundColor: color.paperRaised },
  active: { backgroundColor: color.ink, borderColor: color.ink },
  dot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2 },
  text: { fontSize: 13, fontWeight: '600', color: color.ink },
  inverse: { color: color.paperRaised },
  field: { paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, fontSize: 15, color: color.ink,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, backgroundColor: color.paperRaised },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm, marginTop: space.sm },
  reset: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
