/**
 * StampPickerSheet — bottom sheet for choosing an optional passport stamp to
 * place on a postcard photo.
 *
 * Sections:
 *   "For this location" — universal stamps matching the tagged city/country
 *   "Your stamps"       — the user's earned stamps (approved artwork only)
 *
 * Stamps are never auto-applied; the user always picks explicitly. The list
 * comes from GET /postcards/stamp-overlay-options which already enforces
 * eligibility and privacy (own inventory only).
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, Modal, Pressable, StyleSheet, TextInput,
  ActivityIndicator, ScrollView, Image,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X, Search, Stamp } from 'lucide-react-native';
import { getStampOverlayOptions } from '../services/postcards.ts';
import type { StampOverlayOption } from '../lib/stampOverlay.ts';
import { ProceduralStamp } from './StampOverlayBadge.tsx';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx'; import { errorCopy } from '../lib/errorCopy.ts'; import { TryAgain } from './ui/TryAgain.tsx'; import { codeText, countryName, placeWithCountry, tr } from '../i18n/index.ts'; import { foundIn } from '../lib/foundIn.ts'; import { otherNamesOf } from '../lib/typedNames.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
  onSelect: (option: StampOverlayOption) => void;
  /** Location tagged on the postcard — drives the suggested section. */
  city?: string | null;
  country?: string | null;
}

export function StampPickerSheet({ visible, onClose, onSelect, city, country }: Props) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [suggested, setSuggested] = useState<StampOverlayOption[]>([]);
  const [earned, setEarned] = useState<StampOverlayOption[]>([]);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible) return;
    setQuery('');
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      const res = await getStampOverlayOptions({ city, country });
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setLoadError(errorCopy(res.message, tr('stamps.theStampsCouldNotLoadedPleaseTry')));
        return;
      }
      setSuggested(Array.isArray(res.data.suggested) ? res.data.suggested : []);
      setEarned(Array.isArray(res.data.earned) ? res.data.earned : []);
    })();
    return () => { cancelled = true; };
  }, [visible, city, country, attempt]);

  const q = query.trim();
  const matches = (o: StampOverlayOption) =>
    !q ||
    foundIn(q, o.name) ||
    foundIn(q, o.city) ||
    foundIn(q, `${o.country ?? ''} ${countryName(o.country ?? '')}`, ...otherNamesOf(o.country ?? ''));

  const shownSuggested = useMemo(() => suggested.filter(matches), [suggested, q]);
  const shownEarned = useMemo(() => earned.filter(matches), [earned, q]);
  const empty = !loading && !loadError && shownSuggested.length === 0 && shownEarned.length === 0;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeScrollView style={sp.backdropWrap}>
        <Pressable accessible={false} style={sp.backdrop} onPress={onClose} />
        <View style={[sp.panel, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
          <View style={sp.header}>
            <Text style={sp.title}>{tr('stamps.addAStamp')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('stamps.closeStampPicker')} onPress={onClose} hitSlop={10}>
              <X size={20} color={color.ink} />
            </Pressable>
          </View>

          <View style={sp.searchRow}>
            <Search size={16} color={color.faint} />
            <TextInput
              style={sp.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder={tr('stamps.searchStamps')}
              placeholderTextColor={color.faint}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          {loading && (
            <View style={sp.stateWrap}>
              <ActivityIndicator color={color.signal} />
            </View>
          )}

          {loadError && !loading && (
            <View style={sp.stateWrap}>
              <Text style={sp.stateText}>{loadError}</Text>
              <TryAgain onPress={() => setAttempt((n) => n + 1)} />
            </View>
          )}

          {empty && (
            <View style={sp.stateWrap}>
              <Stamp size={22} color={color.faint} />
              <Text style={sp.stateText}>
                {q ? tr('stamps.noStampsMatchSearch') : tr('stamps.noStampsAvailableYetEarnStampsTraveling')}
              </Text>
            </View>
          )}

          {!loading && !loadError && !empty && (
            <ScrollView style={sp.list} keyboardShouldPersistTaps="handled">
              {shownSuggested.length > 0 && (
                <>
                  <Text style={sp.section}>{tr('stamps.forThisLocation')}</Text>
                  {shownSuggested.map((o) => (
                    <OptionRow key={o.stampDefinitionId} option={o} onPress={() => onSelect(o)} />
                  ))}
                </>
              )}
              {shownEarned.length > 0 && (
                <>
                  <Text style={sp.section}>{tr('stamps.yourStamps')}</Text>
                  {shownEarned.map((o) => (
                    <OptionRow key={o.stampDefinitionId} option={o} onPress={() => onSelect(o)} />
                  ))}
                </>
              )}
            </ScrollView>
          )}
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

function OptionRow({ option, onPress }: { option: StampOverlayOption; onPress: () => void }) {
  const [artFailed, setArtFailed] = useState(false);
  const place = placeWithCountry(option.city, option.country);
  return (
    <Pressable style={sp.row} onPress={onPress}>
      <View style={sp.art}>
        {artFailed ? (
          <ProceduralStamp size={40} label={option.name} ink={color.deep} />
        ) : (
          <Image
            source={{ uri: option.artworkUrl }}
            style={sp.artImg}
            resizeMode="cover"
            onError={() => setArtFailed(true)}
          />
        )}
      </View>
      <View style={sp.rowBody}>
        <Text style={sp.rowName} numberOfLines={1}>{option.name}</Text>
        {place ? <Text style={sp.rowPlace} numberOfLines={1}>{place}</Text> : null}
      </View>
      {option.rarity ? (
        <Text style={sp.rarity}>{codeText(option.rarity).toUpperCase()}</Text>
      ) : null}
    </Pressable>
  );
}

const sp = StyleSheet.create({
  backdropWrap: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(17,17,15,0.45)' },
  panel: {
    backgroundColor: color.paper,
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
    maxHeight: '82%', minHeight: 320,
    paddingTop: space.md,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingBottom: space.sm,
  },
  title: { ...t.heading, color: color.ink },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.lg, marginBottom: space.sm,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, height: 42,
  },
  searchInput: { ...t.body, lineHeight: undefined, minHeight: 22, color: color.ink, flex: 1, minWidth: 0, paddingVertical: 0 },
  stateWrap: { alignItems: 'center', gap: space.sm, paddingVertical: space.xxl, paddingHorizontal: space.xl },
  stateText: { ...t.small, color: color.mute, textAlign: 'center' },
  list: { paddingHorizontal: space.lg },
  section: {
    fontFamily: 'Courier', fontSize: 10, fontWeight: '700', letterSpacing: 1,
    color: color.mute, marginTop: space.md, marginBottom: space.xs,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.sm,
  },
  art: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    backgroundColor: color.haze, overflow: 'hidden',
    alignItems: 'center', justifyContent: 'center',
  },
  artImg: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2 },
  rowBody: { flex: 1, minWidth: 0 },
  rowName: { ...t.bodyStrong, color: color.ink },
  rowPlace: { ...t.small, color: color.mute },
  rarity: {
    fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.8,
    color: color.deep, borderWidth: 1, borderColor: color.haze,
    borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2,
  },
});
