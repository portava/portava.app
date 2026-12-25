/**
 * ProfileViewersSheet — bottom sheet listing users who viewed the current
 * user's profile in the last 7 days.
 * Privacy-opted-out users are already excluded by the API.
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, Pressable, Modal, ScrollView,
  StyleSheet, ActivityIndicator,
} from 'react-native';
import { Avatar } from './ui/Avatar.tsx';
import { X, Eye } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
import { fetchProfileViewers, type ProfileViewer } from '../services/postViewers.ts'; import { formatDate, justNow, formatAgo, tr } from '../i18n/index.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
}

export function ProfileViewersSheet({ visible, onClose }: Props) {
  'use no memo'; const insets = useSafeAreaInsets();
  const [viewers, setViewers] = useState<ProfileViewer[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    fetchProfileViewers().then((r) => {
      setViewers(r.ok && r.data ? r.data : []);
      setLoading(false);
    });
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessible={false} style={s.backdrop} onPress={onClose} />
      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={s.grab} />
        <View style={s.head}>
          <Eye size={16} color={color.signal} />
          <Text style={s.title}>
            {viewers.length > 0 ? tr('profile.profileViewers7Days', { count: viewers.length }) : tr('profile.profileViewers7Days2')}
          </Text>
          <View style={{ flex: 1 }} />
          <Pressable onPress={onClose} hitSlop={8} style={s.closeBtn} accessibilityLabel={tr('profile.closeProfileViewers')} accessibilityRole="button">
            <X size={18} color={color.ink} />
          </Pressable>
        </View>

        {loading ? (
          <View style={s.loading}>
            <ActivityIndicator size="small" color={color.signal} />
          </View>
        ) : viewers.length === 0 ? (
          <View style={s.empty}>
            <Text style={s.emptyText}>{tr('profile.noProfileViewsLast7Days')}</Text>
          </View>
        ) : (
          <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
            {viewers.map((v) => (
              <View key={v.userId} style={s.row}>
                <Avatar uri={v.avatarUrl} name={v.name ?? v.handle} size={40} />
                <View style={s.info}>
                  <Text style={s.name}>{v.name ?? v.handle}</Text>
                  <Text style={s.handle}>@{v.handle}</Text>
                </View>
                <Text style={s.time}>{fmtTime(v.viewedAt)}</Text>
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const diff = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diff < 60) return justNow();
  if (diff < 3600) return formatAgo(Math.floor(diff / 60), 'minute');
  if (diff < 86400) return formatAgo(Math.floor(diff / 3600), 'hour');
  return formatDate(d, { month: 'short', day: 'numeric' });
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(17,17,15,0.4)' },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '65%',
    ...shadow.float,
  },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: color.haze, marginTop: 10, marginBottom: 4 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  title: { ...t.heading, color: color.ink, flexShrink: 1 },
  closeBtn: {
    width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: color.paperRaised,
    borderWidth: 1, borderColor: color.haze,
  },
  loading: { padding: space.xl, alignItems: 'center' },
  empty: { padding: space.xl, alignItems: 'center' },
  emptyText: { ...t.body, color: color.mute },
  list: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  info: { flex: 1 },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  handle: { ...t.small, color: color.mute, fontSize: 12, marginTop: 1 },
  time: { ...t.small, color: color.faint, fontSize: 11 },
});
