import { overlayUri } from '../lib/stampOverlay.ts';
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
  View, Text, Pressable, StyleSheet, TextInput,
  ScrollView, Image,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { Search, Stamp, WifiOff } from 'lucide-react-native';
import { getStampOverlayOptions } from '../services/postcards.ts';
import type { StampOverlayOption } from '../lib/stampOverlay.ts';
import { ProceduralStamp } from './StampOverlayBadge.tsx';
import { space } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, boxShowsFocus, sheetLook } from './ui/SheetParts.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx'; import { errorCopy } from '../lib/errorCopy.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
  onSelect: (option: StampOverlayOption) => void;
  /** Location tagged on the postcard — drives the suggested section. */
  city?: string | null;
  country?: string | null;
}

export function StampPickerSheet({ visible, onClose, onSelect, city, country }: Props) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [suggested, setSuggested] = useState<StampOverlayOption[]>([]);
  const [earned, setEarned] = useState<StampOverlayOption[]>([]);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);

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
        setLoadError(errorCopy(res.message, 'The stamps could not be loaded. Please try again.'));
        return;
      }
      setSuggested(Array.isArray(res.data.suggested) ? res.data.suggested : []);
      setEarned(Array.isArray(res.data.earned) ? res.data.earned : []);
    })();
    return () => { cancelled = true; };
  }, [visible, city, country, attempt]);

  const q = query.trim().toLowerCase();
  const matches = (o: StampOverlayOption) =>
    !q ||
    o.name.toLowerCase().includes(q) ||
    (o.city ?? '').toLowerCase().includes(q) ||
    (o.country ?? '').toLowerCase().includes(q);

  const shownSuggested = useMemo(() => suggested.filter(matches), [suggested, q]);
  const shownEarned = useMemo(() => earned.filter(matches), [earned, q]);
  const empty = !loading && !loadError && shownSuggested.length === 0 && shownEarned.length === 0;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeScrollView style={sp.backdropWrap}>
        <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
        <View style={[sheetLook.page, sp.panel]}>
          <SheetHandle />
          <SheetHeader title="Add a stamp" onClose={onClose} closeLabel="Close stamp picker" />

          <View style={[sp.searchRow, searching && sp.searchOn]}>
            <Search size={20} color={brand.ink} strokeWidth={2.3} />
            <TextInput
              style={sp.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Search stamps" accessibilityLabel="Search stamps"
              placeholderTextColor={brand.secondary}
              autoCapitalize="none"
              autoCorrect={false}
              onFocus={() => setSearching(true)}
              onBlur={() => setSearching(false)}
            />
          </View>

          {loading && <SheetSkeleton rows={4} face={64} label="Loading stamps" />}

          {loadError && !loading && (
            <SheetMessage icon={WifiOff} failed title={loadError} action={{ label: 'Try again', onPress: () => setAttempt((n) => n + 1) }} />
          )}

          {empty && (
            <SheetMessage
              icon={Stamp}
              title={q ? 'No stamps match your search.' : 'No stamps available yet'}
              text={q ? null : 'Earn stamps by traveling, or tag a city with a universal stamp.'}
            />
          )}

          {!loading && !loadError && !empty && (
            <ScrollView style={sp.list} keyboardShouldPersistTaps="handled">
              {shownSuggested.length > 0 && (
                <>
                  <Text accessibilityRole="header" style={sp.section}>For this location</Text>
                  {shownSuggested.map((o) => (
                    <OptionRow key={o.printId ?? o.stampDefinitionId} option={o} onPress={() => onSelect(o)} />
                  ))}
                </>
              )}
              {shownEarned.length > 0 && (
                <>
                  <Text accessibilityRole="header" style={sp.section}>Your stamps</Text>
                  {shownEarned.map((o) => (
                    <OptionRow key={o.printId ?? o.stampDefinitionId} option={o} onPress={() => onSelect(o)} />
                  ))}
                </>
              )}
            </ScrollView>
          )}
          <SheetEnd />
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

function OptionRow({ option, onPress }: { option: StampOverlayOption; onPress: () => void }) {
  const [artFailed, setArtFailed] = useState(false);
  const place = [option.city, option.country].filter(Boolean).join(', ');
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [sp.row, pressed && sp.pressed]} onPress={onPress}>
      <View style={sp.art}>
        {artFailed ? (
          <ProceduralStamp size={60} label={option.name} ink={brand.ink} />
        ) : (
          <Image
            source={{ uri: overlayUri(option.artworkUrl), cache: option.printId ? "reload" : "default" }}
            style={sp.artImg}
            resizeMode="cover"
            onError={() => setArtFailed(true)}
          />
        )}
      </View>
      <View style={sp.rowBody}>
        <Text style={sp.rowName} numberOfLines={2}>{option.name}</Text>
        {place ? <Text style={sp.rowPlace} numberOfLines={1}>{place}</Text> : null}
        {option.printId ? <Text style={sp.rowPlace}>Passport print</Text> : null}
      </View>
      {option.rarity ? (
        <Text style={sp.rarity}>{option.rarity.charAt(0).toUpperCase() + option.rarity.slice(1).replace(/_/g, ' ')}</Text>
      ) : null}
    </Pressable>
  );
}

const sp = StyleSheet.create({
  backdropWrap: { flex: 1, justifyContent: 'flex-end' },
  panel: { maxHeight: '82%', minHeight: 320 },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    marginHorizontal: SHEET_PAD, marginBottom: space.sm,
    borderWidth: 2, borderColor: brand.soft, backgroundColor: brand.soft, borderRadius: 999,
    paddingHorizontal: space.lg, minHeight: 52,
  },
  searchOn: { borderColor: brand.ink },
  searchInput: { flex: 1, minHeight: 44, fontSize: 17, color: brand.ink, paddingVertical: 0, ...boxShowsFocus },
  list: { flexShrink: 1 },
  section: { ...voice.card, color: brand.ink, marginTop: space.md, marginBottom: space.xs, paddingHorizontal: SHEET_PAD },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 76, paddingVertical: 6, paddingHorizontal: SHEET_PAD },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
  art: { width: 64, height: 64, borderRadius: corner.ticket, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  artImg: { width: 64, height: 64 },
  rowBody: { flex: 1, minWidth: 0, gap: 1 },
  rowName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  rowPlace: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  rarity: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.15, color: brand.ink },
});
