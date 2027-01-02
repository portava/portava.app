import React, { createContext, useContext, useState, useCallback, useRef } from 'react';
import { router } from 'expo-router';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { View, Text, Pressable, ScrollView, ActivityIndicator, StyleSheet, Animated } from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Plus, Search, MapPin } from 'lucide-react-native';
import type { AttachSource, AttachTarget, AttachTargetType } from '../types/models.ts';
import { useAttachments } from '../context/AttachmentStore.tsx';
import { attachTripTargets, attachPlanTargets, TRIP_GROUP_LABEL, PLAN_GROUP_LABEL } from '../data/attachTargets.ts';
import { radius, space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { SheetHead, choice, field, people, sheet } from './ui/formKit.tsx';

/**
 * Attach controller. Wrap the app once; any card calls useAttach().open(source, kind)
 * to launch the bottom-sheet selector. Handles attach → toast → close. One shared
 * sheet across Discovery / Pulse / Trip / Saved.
 */
type OpenFn = (source: AttachSource, kind: AttachTargetType) => void;
const AttachContext = createContext<{ open: OpenFn } | null>(null);

export function AttachControllerProvider({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const { createAttachment, isAttached } = useAttachments();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<AttachSource | null>(null);
  const [kind, setKind] = useState<AttachTargetType>('trip');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // toast
  const [toast, setToast] = useState<string | null>(null);
  const toastY = useRef(new Animated.Value(80)).current;
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    Animated.spring(toastY, { toValue: 0, useNativeDriver: true }).start();
    setTimeout(() => {
      Animated.timing(toastY, { toValue: 80, duration: 220, useNativeDriver: true }).start(() => setToast(null));
    }, 2200);
  }, [toastY]);

  const openSheet: OpenFn = useCallback((src, k) => {
    setSource(src); setKind(k); setQuery(''); setError(null); setOpen(true);
  }, []);

  const targets = kind === 'trip' ? attachTripTargets : attachPlanTargets;
  const groupLabel = kind === 'trip' ? TRIP_GROUP_LABEL : PLAN_GROUP_LABEL;
  const filtered = query
    ? targets.filter((tg) => tg.title.toLowerCase().includes(query.toLowerCase()))
    : targets;
  const groups = Array.from(new Set(filtered.map((tg) => tg.group)));

  async function attachTo(target: AttachTarget) {
    if (!source) return;
    if (isAttached(source.id, target.id)) { showToast('Already added to ' + target.title); setOpen(false); return; }
    setBusyId(target.id); setError(null);
    try {
      await createAttachment(source, target);
      setOpen(false);
      showToast(`Added to ${target.title}`);
    } catch {
      setError('Couldn’t add. Please try again.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <AttachContext.Provider value={{ open: openSheet }}>
      {children}

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable accessible={false} style={sheet.shade} onPress={() => setOpen(false)} />
        <View style={[sheet.body, s.sheet, { paddingBottom: insets.bottom + space.lg }]}>
          <SheetHead title={kind === 'trip' ? 'Add to Trip' : 'Add to Plan'} onClose={() => setOpen(false)} closeLabel="Close" />

          {/* item preview */}
          {source ? (
            <View style={s.preview}>
              <View style={{ flex: 1 }}>
                <Text style={people.name} numberOfLines={1}>{source.title}</Text>
                <Text style={people.more} numberOfLines={1}>
                  {[source.category, source.city].filter(Boolean).join(' · ') || 'Item'}
                </Text>
              </View>
            </View>
          ) : null}

          {/* search */}
          {targets.length > 4 ? (
            <View style={[field.box, field.row]}>
              <Search size={20} strokeWidth={2.4} color={brand.ink} />
              <Text style={[field.text, field.empty]}>{query || `Search ${kind === 'trip' ? 'trips' : 'plans'}…`}</Text>
            </View>
          ) : null}

          {error ? <Text style={field.error}>{error}</Text> : null}

          <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: space.sm }}>
            {groups.map((grp) => (
              <View key={grp} style={{ gap: space.xs }}>
                <Text style={people.section}>{groupLabel[grp] ?? grp}</Text>
                {filtered.filter((tg) => tg.group === grp).map((target) => {
                  const already = source ? isAttached(source.id, target.id) : false;
                  const busy = busyId === target.id;
                  return (
                    <Pressable key={target.id} style={({ pressed }) => [people.row, pressed && choice.pressed]} onPress={() => attachTo(target)} disabled={busy} accessibilityLabel={[target.title, target.subtitle, already && 'Added'].filter(Boolean).join(', ')} accessibilityState={{ busy }}>
                      <MapPin size={24} strokeWidth={2.2} color={brand.orange} />
                      <View style={{ flex: 1 }}>
                        <Text style={people.name} numberOfLines={1}>{target.title}</Text>
                        {target.subtitle ? <Text style={people.more} numberOfLines={1}>{target.subtitle}</Text> : null}
                      </View>
                      {busy ? <ActivityIndicator size="small" color={brand.ink} />
                        : already ? <View style={people.tag}><Check size={16} strokeWidth={2.6} color={brand.ink} /><Text style={people.tagText}>Added</Text></View>
                        : <Plus size={24} strokeWidth={2.3} color={brand.ink} />}
                    </Pressable>
                  );
                })}
              </View>
            ))}

            {/* create new */}
            <Pressable style={({ pressed }) => [sheet.main, pressed && choice.pressed]} onPress={() => closeThenNavigate(() => setOpen(false), '/trip/new')}>
              <Plus size={20} strokeWidth={2.4} color={brand.ink} />
              <Text style={sheet.mainText}>{kind === 'trip' ? 'Create New Trip' : 'Create New Plan'}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </Modal>

      {/* toast */}
      {toast ? (
        <Animated.View style={[s.toast, { transform: [{ translateY: toastY }], bottom: insets.bottom + 84 }]} pointerEvents="none">
          <Check size={18} strokeWidth={2.6} color={brand.orange} />
          <Text style={s.toastText}>{toast}</Text>
        </Animated.View>
      ) : null}
    </AttachContext.Provider>
  );
}

export function useAttach() {
  const ctx = useContext(AttachContext);
  return ctx ?? { open: () => {} }; // safe no-op if provider missing
}

const s = StyleSheet.create({
  sheet: { position: 'absolute', bottom: 0, left: 0, right: 0, marginHorizontal: 'auto', paddingHorizontal: 20, gap: space.md },
  preview: { flexDirection: 'row', alignItems: 'center', backgroundColor: brand.soft, borderRadius: 18, padding: 14 },
  toast: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: brand.ink, paddingHorizontal: 20, paddingVertical: 14, borderRadius: radius.pill },
  toastText: { ...choice.text, color: brand.paper },
});
