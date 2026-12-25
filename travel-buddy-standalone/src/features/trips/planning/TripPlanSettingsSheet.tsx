import React, { useState, useEffect, useCallback } from 'react'; import { showAlert } from '../../../lib/showAlert.ts'; import { identityHandle, identityRealName, primaryIdentityText, secondaryIdentityText } from '../../../lib/displayIdentity.ts';
import {
  View, Text, Pressable, Modal, StyleSheet, ActivityIndicator,
  ScrollView,
} from 'react-native';
import { X, Users, Lock, UserCheck, CheckCircle2 } from 'lucide-react-native';
import {
  fetchTripPlanPermission, updateTripPlanPermission,
  type PlanEditPermission, type TripPlanPermissionResult,
} from './tripPlan.ts';
import { color, space, radius, type as t, avatar } from '../../../theme/tokens.ts'; import { getTripMembers, type FriendUser } from '../../../services/friends.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts'; import { letterOf } from '../../../lib/signNames.ts';

type MemberRow = FriendUser;
const hasName = (m: MemberRow) => Boolean(identityRealName(m) || identityHandle(m));

const PERMISSION_OPTIONS: {
  value: PlanEditPermission;
  label: string;
  description: string;
  icon: React.ReactNode;
}[] = [
  {
    value: 'all_members',
    label: tr('tripPayments.allMembers'),
    description: tr('tripPayments.anyAcceptedTripMemberCanAddEdit'),
    icon: <Users size={18} color={color.deep} />,
  },
  {
    value: 'specific_members',
    label: tr('tripPayments.specificMembers'),
    description: tr('tripPayments.onlyMembersChoosePlusCanEditPlan'),
    icon: <UserCheck size={18} color="#7A4DBF" />,
  },
  {
    value: 'owner_only',
    label: tr('tripPayments.ownerOnly'),
    description: tr('tripPayments.onlyCanEditPlanMembersCanStill'),
    icon: <Lock size={18} color={color.signal} />,
  },
];

export function TripPlanSettingsSheet({
  visible,
  tripId,
  onClose,
  onSaved,
}: {
  visible: boolean;
  tripId: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [permission, setPermission] = useState<PlanEditPermission>('all_members');
  const [selectedEditors, setSelectedEditors] = useState<string[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [membersLoading, setMembersLoading] = useState(false); const [membersFailed, setMembersFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result: TripPlanPermissionResult = await fetchTripPlanPermission(tripId);
      setPermission(result.planEditPermission);
      setSelectedEditors(result.planEditors);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  const loadMembers = useCallback(async () => {
    if (members.length > 0) return;
    setMembersLoading(true);
    setMembersFailed(false);
    try {
      const res = await getTripMembers(tripId);
      // A list that could not be read is not an empty trip.
      if (res.ok && Array.isArray(res.data?.members)) setMembers(res.data.members);
      else setMembersFailed(true);
    } catch {
      setMembersFailed(true);
    } finally {
      setMembersLoading(false);
    }
  }, [tripId, members.length]);

  useEffect(() => {
    if (visible) {
      load();
    } else {
      setMembers((prev) => (prev.some(hasName) ? prev : [])); // a list without any name is read again next time
    }
  }, [visible, load]);

  useEffect(() => {
    if (visible && permission === 'specific_members') {
      loadMembers();
    }
  }, [visible, permission, loadMembers]);

  // Nobody is chosen without a name; taking an editor off always works.
  const nameless = members.filter((m) => !hasName(m)).map((m) => m.id);

  const toggleEditor = (userId: string) => {
    setSelectedEditors((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const editors = permission === 'specific_members' ? selectedEditors : undefined;
      await updateTripPlanPermission(tripId, permission, editors);
      onSaved?.();
      onClose();
    } catch (e: any) {
      showAlert(tr('common.error'), errorCopy(e, tr('tripPayments.couldNotSaveSettings')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable accessible={false} style={s.overlay} onPress={onClose} />
      <View style={s.sheet}>
        <View style={s.handle} />

        <View style={s.header}>
          <Text style={s.title}>{tr('tripPayments.planEditing')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('tripPayments.closeTripPlanSettings')} onPress={onClose} hitSlop={8}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>

        <Text style={s.subtitle}>{tr('tripPayments.whoCanAddEditItemsTripsPlan')}</Text>

        {loading ? (
          <ActivityIndicator color={color.signal} style={{ marginVertical: space.lg }} />
        ) : (
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.body}>
            {PERMISSION_OPTIONS.map((opt) => {
              const active = permission === opt.value;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(active) }}
                  key={opt.value}
                  style={[s.option, active && s.optionActive]}
                  onPress={() => setPermission(opt.value)}
                >
                  <View style={s.optionIcon}>{opt.icon}</View>
                  <View style={s.optionText}>
                    <Text style={[s.optionLabel, active && s.optionLabelActive]}>{opt.label}</Text>
                    <Text style={s.optionDesc}>{opt.description}</Text>
                  </View>
                  {active && <CheckCircle2 size={18} color={color.deep} />}
                </Pressable>
              );
            })}

            {permission === 'specific_members' && (
              <View style={s.memberSection}>
                <Text style={s.memberLabel}>{tr('tripPayments.chooseWhoCanEdit')}</Text>
                {!membersLoading && !membersFailed && nameless.length > 0 ? (
                  <Text style={s.optionDesc} testID="plan-editors-nameless">
                    {nameless.length === members.length
                      ? tr('tripPayments.theNamesCouldNotLoadedSoCant')
                      : tr('tripPayments.someoneHereShownWithoutNameCantChoose')}
                  </Text>
                ) : null}
                {membersLoading ? (
                  <ActivityIndicator color={color.signal} style={{ marginVertical: space.md }} />
                ) : membersFailed ? (
                  <Pressable accessibilityRole="button" onPress={() => { void loadMembers(); }} testID="plan-editors-unread">
                    <Text style={s.noMembers}>{tr('tripPayments.theTripMembersCouldNotLoadedTap')}</Text>
                  </Pressable>
                ) : members.length === 0 ? (
                  <Text style={s.noMembers}>{tr('tripPayments.noOtherMembersTripYet')}</Text>
                ) : (
                  members.map((m) => {
                    const selected = selectedEditors.includes(m.id);
                    const closed = !selected && nameless.includes(m.id);
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: Boolean(selected), disabled: closed }}
                        disabled={closed}
                        key={m.id}
                        style={[s.memberRow, selected && s.memberRowActive, closed && s.memberRowClosed]}
                        onPress={() => toggleEditor(m.id)}
                      >
                        <View style={s.memberAvatar}>
                          <Text style={s.memberAvatarText}>{letterOf(primaryIdentityText(m).replace(/^@/, ''))}</Text>
                        </View>
                        <View style={s.memberInfo}>
                          <Text style={s.memberName}>{primaryIdentityText(m)}</Text>
                          {secondaryIdentityText(m) ? <Text style={s.memberHandle}>{secondaryIdentityText(m)}</Text> : null}
                        </View>
                        {selected && <CheckCircle2 size={16} color={color.deep} />}
                      </Pressable>
                    );
                  })
                )}
              </View>
            )}

            <View style={s.actions}>
              <Pressable style={s.cancelBtn} onPress={onClose} disabled={saving}>
                <Text style={s.cancelBtnText}>{tr('common.cancel')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr('common.save')}
                accessibilityState={{ busy: Boolean(saving) }}
                style={[s.saveBtn, saving && s.saveBtnDisabled]} onPress={handleSave} disabled={saving}>
                {saving
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={s.saveBtnText}>{tr('common.save')}</Text>
                }
              </Pressable>
            </View>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: space.lg, paddingBottom: 36, maxHeight: '80%',
  },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginTop: 10, marginBottom: space.md },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm },
  title: { ...t.title, color: color.ink, fontSize: 18, flexShrink: 1 },
  subtitle: { ...t.body, color: color.mute, marginBottom: space.lg },
  body: { gap: space.sm, paddingBottom: 4 },

  option: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    padding: space.md, borderRadius: radius.md,
    borderWidth: 1.5, borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  optionActive: { borderColor: color.deep, backgroundColor: '#EEF4FF' },
  optionIcon: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#F0F4FF', alignItems: 'center', justifyContent: 'center' },
  optionText: { flex: 1 },
  optionLabel: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  optionLabelActive: { color: color.deep },
  optionDesc: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 18 },

  memberSection: { marginTop: space.sm, gap: space.sm },
  memberLabel: { ...t.small, color: color.mute, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', fontSize: 11 },
  noMembers: { ...t.body, color: color.mute, textAlign: 'center', paddingVertical: space.md },
  memberRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    padding: space.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  memberRowActive: { borderColor: color.deep, backgroundColor: '#EEF4FF' },
  memberRowClosed: { opacity: 0.6 },
  memberAvatar: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center' },
  memberAvatarText: { ...t.small, color: '#fff', fontWeight: '700' },
  memberInfo: { flex: 1 },
  memberName: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  memberHandle: { ...t.small, color: color.mute },

  actions: { flexDirection: 'row', gap: space.md, marginTop: space.lg },
  cancelBtn: { flex: 1, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, alignItems: 'center' },
  cancelBtnText: { ...t.bodyStrong, color: color.mute },
  saveBtn: { flex: 1, padding: space.md, borderRadius: radius.md, backgroundColor: color.deep, alignItems: 'center' },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnText: { ...t.bodyStrong, color: '#fff' },
});
