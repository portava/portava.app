import React, { useState, useEffect, useCallback } from 'react'; import { showAlert } from '../../../lib/showAlert.ts'; import { identityHandle, identityRealName, primaryIdentityText, secondaryIdentityText } from '../../../lib/displayIdentity.ts';
import {
  View, Text, Pressable, StyleSheet,
  ScrollView,
} from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { Check, Users, Lock, UserCheck, type LucideIcon } from 'lucide-react-native';
import {
  fetchTripPlanPermission, updateTripPlanPermission,
  type PlanEditPermission, type TripPlanPermissionResult,
} from './tripPlan.ts';
import { brand } from '../../../theme/brand.ts'; import { avatar } from '../../../theme/tokens.ts';
import { SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetSkeleton, sheetLook } from '../../../components/ui/SheetParts.tsx';
import { OptionRow } from '../../../components/itinerary/planForm.tsx'; import { PlanButton } from './planKit.tsx';
import { people } from '../../../components/ui/formKit.tsx'; import { getTripMembers, type FriendUser } from '../../../services/friends.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

type MemberRow = FriendUser;
const hasName = (m: MemberRow) => Boolean(identityRealName(m) || identityHandle(m));

const PERMISSION_OPTIONS: {
  value: PlanEditPermission;
  label: string;
  description: string;
  icon: LucideIcon;
}[] = [
  {
    value: 'all_members',
    label: 'All members',
    description: 'Any accepted trip member can add and edit plan items.',
    icon: Users,
  },
  {
    value: 'specific_members',
    label: 'Specific members',
    description: 'Only members you choose (plus you) can edit the plan.',
    icon: UserCheck,
  },
  {
    value: 'owner_only',
    label: 'Owner only',
    description: 'Only you can edit the plan. Members can still view it.',
    icon: Lock,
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
      showAlert('There was a problem', errorCopy(e, 'Could not save settings.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
        <Pressable accessible={false} tabIndex={-1} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[sheetLook.page, s.sheet]}>
          <SheetHandle />
          <SheetHeader title="Plan editing" subtitle="Who can add and edit items in this trip's plan?" closeLabel="Close trip plan settings" onClose={onClose} />

          {loading ? (
            <SheetSkeleton rows={3} round={false} />
          ) : (
            <>
              <ScrollView showsVerticalScrollIndicator={false} style={s.scroll} contentContainerStyle={s.body}>
                {PERMISSION_OPTIONS.map((opt) => (
                  <OptionRow key={opt.value} icon={opt.icon} label={opt.label} detail={opt.description} on={permission === opt.value} onPress={() => setPermission(opt.value)} />
                ))}

                {permission === 'specific_members' && (
                  <View>
                    <Text accessibilityRole="header" style={people.section}>Choose who can edit</Text>
                    {!membersLoading && !membersFailed && nameless.length > 0 ? (
                      <Text style={s.note} testID="plan-editors-nameless">
                        {nameless.length === members.length
                          ? "The names could not be loaded, so you can't choose anyone new right now. You can still take someone off."
                          : "Someone here is shown without a name. You can't choose them, but you can take them off."}
                      </Text>
                    ) : null}
                    {membersLoading ? (
                      <SheetSkeleton rows={2} label="Loading the trip members" />
                    ) : membersFailed ? (
                      <Pressable accessibilityRole="button" onPress={() => { void loadMembers(); }} testID="plan-editors-unread" style={({ pressed }) => [s.unread, pressed && s.pressed]}>
                        <Text style={s.unreadText}>The trip members could not be loaded. Tap to try again.</Text>
                      </Pressable>
                    ) : members.length === 0 ? (
                      <Text style={s.note}>No other members in this trip yet.</Text>
                    ) : (
                      members.map((m) => {
                        const selected = selectedEditors.includes(m.id);
                        const closed = !selected && nameless.includes(m.id);
                        return (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ selected: Boolean(selected), disabled: closed }} aria-pressed={Boolean(selected)}
                            disabled={closed}
                            key={m.id}
                            style={({ pressed }) => [people.row, closed && s.closed, pressed && s.pressed]}
                            onPress={() => toggleEditor(m.id)}
                          >
                            <View style={s.face}>
                              <Text style={s.faceText}>{primaryIdentityText(m).replace(/^@/, '').charAt(0).toUpperCase()}</Text>
                            </View>
                            <View style={people.words}>
                              <Text style={people.name}>{primaryIdentityText(m)}</Text>
                              {secondaryIdentityText(m) ? <Text style={people.more}>{secondaryIdentityText(m)}</Text> : null}
                            </View>
                            <View style={[s.check, selected && s.checkOn]}>{selected ? <Check size={17} strokeWidth={3} color={brand.paper} /> : null}</View>
                          </Pressable>
                        );
                      })
                    )}
                  </View>
                )}
              </ScrollView>
              <SheetFoot>
                <SheetButton label="Save" busy={saving} disabled={saving} onPress={() => { void handleSave(); }} />
                <PlanButton wide tone="soft" label="Cancel" onPress={onClose} disabled={saving} />
              </SheetFoot>
            </>
          )}
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8, gap: 10 },
  pressed: { opacity: 0.8 },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginBottom: 8 },
  unread: { minHeight: 56, borderRadius: 20, justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  unreadText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  closed: { opacity: 0.6 },
  face: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  faceText: { fontSize: 20, lineHeight: 24, fontWeight: '800', color: brand.paper },
  check: { width: avatar.s28, height: avatar.s28, borderRadius: 9, borderWidth: 2, borderColor: '#85858D', alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: brand.ink, borderColor: brand.ink },
});
