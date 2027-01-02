import React, { createContext, useContext, useState, useRef, useMemo, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, Alert, ScrollView, Animated, PanResponder,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import {
  AlertTriangle, ArrowDown, ArrowUp, BedDouble, CalendarOff, CheckCircle2, CircleDashed, Clock, GripVertical, Info, MapPin, MoreHorizontal, Pencil, Plane, Shapes, Ticket,
  TrainFront, Trash2, Users, Utensils, type LucideIcon,
} from 'lucide-react-native';
import { router } from 'expo-router';
import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts'; import { useDeadlineClock } from '../../hooks/useDeadlineClock.ts';
import type { TripPlanItem, TripPlanCategory, TripPlanItemStatus } from '../../types/models.ts';
import { removePlanItem, updatePlanItem, reorderTimelineStops } from '../../features/trips/planning/tripPlan.ts';
import { planChangeWords } from '../../features/trips/planning/planChangeError.ts';
import { closeThenRun } from '../../lib/deferredNavigate.ts';
import { LOCK_LABEL, statusLabel } from './LockTypeSelector.tsx';
import { avatar, color } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { knownInstant, movedEventText, planDay, planTimeKind, planTimeText, samePlanSlot } from '../../lib/planTime.ts'; import { isGemPlanSource } from '../../lib/gemPlanSource.ts'; import { mayChangePlanItem, mayEditPlanItem } from '../../lib/privatePlan.ts'; import { followsLayover, isLayoverPlanSource, ownLayoverOf } from '../../lib/layoverPlanSource.ts'; import { formatISODay } from '../../lib/dateTime/formatters.ts'; import { todayIn } from '../../lib/tripDayCount.ts';
import { tripZoneAt, type TripZones } from '../../lib/bookingTime.ts';

// ── Category / status maps ─────────────────────────────────────────────────────

export const CAT_STYLE: Record<TripPlanCategory, { icon: LucideIcon; label: string }> = {
  accommodation: { icon: BedDouble,    label: 'Stay' },
  activity:      { icon: Ticket,       label: 'Activity' },
  dining:        { icon: Utensils,     label: 'Dining' },
  transport:     { icon: TrainFront,   label: 'Transport' },
  free_time:     { icon: CircleDashed, label: 'Free time' },
  meeting_point: { icon: Users,        label: 'Meetup' },
  layover:       { icon: Plane,        label: 'Layover' },
  other:         { icon: Shapes,       label: 'Other' },
};

/** The states in which somebody still has to do something. */
const OPEN_STATUS: readonly string[] = ['tentative', 'moved', 'cancelled'];

// ── Helpers ───────────────────────────────────────────────────────────────────

export function dayLabel(key: string, tripStartDate: string | null | undefined): string {
  if (key === '__unscheduled__') return 'Unscheduled';
  const d = new Date(key + 'T00:00:00');
  if (isNaN(d.getTime())) return key;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const ms = d.getTime();
  if (ms === today.getTime()) return 'Today';
  if (ms === tomorrow.getTime()) return 'Tomorrow';
  if (tripStartDate) {
    const start = new Date(tripStartDate + 'T00:00:00');
    if (!isNaN(start.getTime())) {
      const dayNum = Math.round((ms - start.getTime()) / 86_400_000) + 1;
      if (dayNum >= 1) return `Day ${dayNum}, ${formatISODay(key, undefined, { month: 'short', day: 'numeric' })}`;
    }
  }
  return formatISODay(key, undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

/**
 * The first day of the plan that is not over yet: every day before it is over, both on this phone and where the trip is.
 * A trip has one zone, and its plans may lie in others: a day is over when it is over in all of them. Without any zone it
 * is the last place on earth where it is still yesterday. A day is called over too late rather than too early.
 */
export function firstDayLeft(items: readonly { timeZone?: string | null }[], timezone: string | null | undefined, now: number): string {
  const known = [...new Set([timezone, ...items.map((i) => i.timeZone)].flatMap((zone) => zone || []))], last = new Date(now - 43_200_000).toISOString().slice(0, 10); // UTC-12, reckoned: a phone may not know "Etc/GMT+12", nor every zone, and todayIn then names its own day
  return [todayIn(null, now), ...(known.length ? known.map((zone) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return todayIn(zone, now); } catch { return last; } }) : [last])].sort()[0]!;
}

// ── Day bucket type ───────────────────────────────────────────────────────────

export interface DayBucket { key: string; items: TripPlanItem[] }

// ── Warning badge strip ───────────────────────────────────────────────────────

const WARN_SHORT: Record<string, string> = {
  time_overlap:       'Conflict',
  duplicate:          'Duplicate',
  outside_trip_dates: 'Off-schedule',
  missing_location:   'No location',
  // Distinct from missing_location: a location name IS known, it just lacks
  // coordinates to place on the map. Must never share missing_location's text —
  // showing "No location" next to a visible location name is self-contradictory.
  unmapped_location:  'Can\'t map',
  cancelled_source:   'Cancelled',
};

function WarningBadges({ warnings }: { warnings: string[] }) {
  if (!warnings || warnings.length === 0) return null;
  return (
    <View style={wb.row}>
      {warnings.map((w) => (
        <View key={w} style={wb.badge}>
          <AlertTriangle size={15} strokeWidth={2.4} color={brand.strong} />
          <Text style={wb.text}>{WARN_SHORT[w] ?? w}</Text>
        </View>
      ))}
    </View>
  );
}

// ── Item card ─────────────────────────────────────────────────────────────────

interface PlanItemCardProps {
  item: TripPlanItem;
  currentUserId: string;
  isOwner: boolean;
  canEdit: boolean;
  tripId: string;
  onPress: (item: TripPlanItem) => void;
  onOpenLayover: (sessionId: string) => void;
  onEditPress: (item: TripPlanItem) => void;
  onRemove: (id: string) => void;
  onMarkDone: (id: string) => void;
  onMarkTentative: (id: string) => void;
  onEdited: (updated: TripPlanItem) => void;
  onMoveToUnscheduled: (id: string) => void;
  onEarlier?: () => void;
  onLater?: () => void;
  dragHandlers?: object;
  isDragging?: boolean;
}

function PlanItemCard({
  item, currentUserId, isOwner, canEdit, tripId,
  onPress, onOpenLayover, onEditPress, onRemove, onMarkDone, onMarkTentative, onEdited, onMoveToUnscheduled,
  dragHandlers, isDragging, onEarlier, onLater,
}: PlanItemCardProps) {
  'use no memo'; const [menuOpen, setMenuOpen] = useState(false);
  const cat = CAT_STYLE[item.category] ?? CAT_STYLE.other;
  const viewer = { id: currentUserId, isOwner, canEdit }, canAct = mayChangePlanItem(item, viewer), mayEdit = mayEditPlanItem(item, viewer), hasMenu = canAct || !!onEarlier || !!onLater; // "View details" alone is no menu: a tap on the row does that
  const timeStr = planTimeText(item), moved = movedEventText(item, tripZoneAt(item.movedTo?.startsAt, useContext(ZonesOfTrip)));
  // A row of the viewer's own layover leads into the layover. Its details stay under Options.
  const layover = ownLayoverOf(item, currentUserId);
  // Asked each time the menu opens, because the layover ends on its own.
  const follows = menuOpen && followsLayover(item, currentUserId);

  return (
    <>
      <View style={[ic.row, isDragging && ic.rowDragging]}>
        <View style={ic.rail}>
          <View style={[ic.dot, item.status === 'done' && ic.dotDone, OPEN_STATUS.includes(item.status) && ic.dotOpen]} />
          <View style={ic.track} />
        </View>
        <Pressable
          style={({ pressed }) => [ic.card, pressed && ic.pressed]}
          accessibilityRole="button" accessibilityHint={layover ? 'Opens this layover' : undefined}
          onPress={() => { if (layover) onOpenLayover(layover); else onPress(item); }}
        >
          {timeStr ? <Text style={[ic.time, item.status === 'done' && ic.over]}>{timeStr}</Text> : null}
          <Text style={[timeStr ? ic.title : ic.titleAlone, item.status === 'done' && ic.titleDone]} numberOfLines={3}>
            {item.title}
          </Text>
          {item.locationName ? <Text style={ic.metaText} numberOfLines={2}>{item.locationName}</Text>
            : (item.category === 'accommodation' || item.category === 'meeting_point') ? (
              <View style={ic.missing}>
                <MapPin size={16} strokeWidth={2.3} color={brand.strong} />
                <Text style={ic.missingText}>Location TBD</Text>
              </View>
            ) : null}
          <WarningBadges warnings={item.warnings ?? []} />
          {moved && <Text style={ic.metaText}>{moved}</Text>}

          <View style={ic.tags}>
            <View style={ic.kind}>
              <cat.icon size={17} strokeWidth={2.2} color={brand.ink} />
              <Text style={ic.tagText}>{cat.label}</Text>
            </View>
            <View style={[ic.tag, OPEN_STATUS.includes(item.status) && ic.tagOpen]}>
              <Text style={ic.tagText}>{statusLabel(item)}</Text>
            </View>
            {item.lockType && item.lockType !== 'flexible' && (
              <View style={ic.tag}><Text style={ic.tagText}>{LOCK_LABEL[item.lockType]}</Text></View>
            )}
            {item.sourceType !== 'manual' && item.category !== 'layover' && (
              <View style={ic.tag}>
                <Text style={ic.tagText}>{item.sourceType === 'meetup' ? 'Meetup' : isGemPlanSource(item.sourceType) ? 'Hidden Gem' : isLayoverPlanSource(item.sourceType) ? 'Layover' : 'Place'}</Text>
              </View>
            )}
          </View>
        </Pressable>
        <View>
          {hasMenu && (
            <Pressable accessibilityRole="button" accessibilityLabel={`Options for ${item.title}`}
              onPress={() => setMenuOpen(true)} style={({ pressed }) => [ic.moreBtn, pressed && ic.pressed]}>
              <MoreHorizontal size={22} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          )}
          {canEdit && dragHandlers && (
            <View testID="plan-item-drag-handle" style={ic.handle} {...dragHandlers}>
              <GripVertical size={22} strokeWidth={2.2} color={isDragging ? brand.ink : brand.secondary} />
            </View>
          )}
        </View>
      </View>

      <Modal visible={menuOpen && hasMenu} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable accessible={false} tabIndex={-1} style={ic.menuOverlay} onPress={() => setMenuOpen(false)}>
          <ScrollView style={ic.menu} contentContainerStyle={ic.menuSheet}>
            <Text accessibilityRole="header" style={ic.menuTitle} numberOfLines={3}>{item.title}</Text>

            <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onPress(item); }}>
              <Info size={23} strokeWidth={2.1} color={brand.ink} />
              <Text style={ic.menuItemText}>View details</Text>
            </Pressable>

            {hasMenu && (
              <>
                {mayEdit && <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onEditPress(item); }}>
                  <Pencil size={23} strokeWidth={2.1} color={brand.ink} />
                  <Text style={ic.menuItemText}>{follows ? 'Edit' : 'Edit / Reschedule'}</Text>
                </Pressable>}

                {onEarlier && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onEarlier(); }}>
                    <ArrowUp size={23} strokeWidth={2.1} color={brand.ink} />
                    <Text style={ic.menuItemText}>Move earlier</Text>
                  </Pressable>
                )}
                {onLater && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onLater(); }}>
                    <ArrowDown size={23} strokeWidth={2.1} color={brand.ink} />
                    <Text style={ic.menuItemText}>Move later</Text>
                  </Pressable>
                )}

                {follows && layover && (
                  <>
                    <Text style={ic.menuNote}>This follows your layover. Change it there.</Text>
                    <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => closeThenRun(() => setMenuOpen(false), () => onOpenLayover(layover))}>
                      <Plane size={23} strokeWidth={2.1} color={brand.ink} />
                      <Text style={ic.menuItemText}>Open this layover</Text>
                    </Pressable>
                  </>
                )}
                {mayEdit && !follows && planDay(item) && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onMoveToUnscheduled(item.id); }}>
                    <CalendarOff size={23} strokeWidth={2.1} color={brand.ink} />
                    <Text style={ic.menuItemText}>Move to unscheduled</Text>
                  </Pressable>
                )}

                {canAct && !follows && item.status !== 'done' && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onMarkDone(item.id); }}>
                    <CheckCircle2 size={23} strokeWidth={2.1} color={brand.ink} />
                    <Text style={ic.menuItemText}>Mark as done</Text>
                  </Pressable>
                )}
                {canAct && !follows && item.status !== 'tentative' && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onMarkTentative(item.id); }}>
                    <Clock size={23} strokeWidth={2.1} color={brand.ink} />
                    <Text style={ic.menuItemText}>Mark as tentative</Text>
                  </Pressable>
                )}

                {canAct && !follows && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onRemove(item.id); }}>
                    <Trash2 size={23} strokeWidth={2.1} color={brand.strong} />
                    <Text style={[ic.menuItemText, ic.menuItemHard]}>Remove from plan</Text>
                  </Pressable>
                )}
              </>
            )}

            <Pressable accessibilityRole="button" style={ic.menuCancel} onPress={() => setMenuOpen(false)}>
              <Text style={ic.menuCancelText}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </Pressable>
      </Modal>
    </>
  );
}

// ── Draggable item list ───────────────────────────────────────────────────────

interface DraggableItemListProps {
  filtered: boolean;
  onOrderUncertain?: () => void;
  items: TripPlanItem[];
  tripId: string;
  currentUserId: string;
  isOwner: boolean;
  canEdit: boolean;
  onItemPress: (item: TripPlanItem) => void;
  onEditPress: (item: TripPlanItem) => void;
  onItemsChanged: (updater: (prev: TripPlanItem[]) => TripPlanItem[]) => void;
  onRemove: (id: string) => void;
  onMarkDone: (id: string) => void;
  onMarkTentative: (id: string) => void;
  onMoveToUnscheduled: (id: string) => void;
  firstWarnedId?: string;
  warnedItemRef?: React.RefObject<View | null>;
  /** The item before which this moment lies; '' is after the last one. */
  nowBefore?: string | null;
}

const startOf = (item: TripPlanItem) => knownInstant(planTimeKind(item), item.startsAt, item.timeZone);

/** Where this moment stands in the plan of today, or null: only times that are known for certain say so. */
function nowPlace(items: TripPlanItem[]): string | null {
  const now = Date.now();
  const starts = items.map(startOf);
  if (starts.every((at) => at === null)) return null;
  const next = starts.findIndex((at) => at !== null && at > now);
  return next < 0 ? '' : items[next].id;
}

function NowLine() {
  return (
    <View style={nw.row} testID="plan-now">
      <View style={nw.rail}><View style={nw.dot} /><View style={nw.track} /></View>
      <Text style={nw.text}>Now</Text>
      <View style={nw.line} />
    </View>
  );
}

function DraggableItemList({
  items, tripId, currentUserId, isOwner, canEdit, filtered, onOrderUncertain,
  onItemPress, onEditPress, onItemsChanged,
  onRemove, onMarkDone, onMarkTentative, onMoveToUnscheduled,
  firstWarnedId, warnedItemRef, nowBefore,
}: DraggableItemListProps) {
  // Local display order (IDs); actual item data comes from `items` prop.
  const [order, setOrder] = useState<string[]>(() => items.map((i) => i.id));
  const itemMap = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items]);
  const once = useOncePerVisit();

  // Drag state (refs for gesture tracking, state for re-render triggers)
  const activeIdxRef = useRef(-1);
  const activeAnim = useRef(new Animated.Value(0)).current;
  const [, forceUpdate] = useState(0);
  const currentDragIdx = useRef(-1); // tracks current visual swap position
  const itemHeightsRef = useRef<Record<string, number>>({});

  const getEstimatedHeight = useCallback((id: string) => {
    return itemHeightsRef.current[id] ?? 100;
  }, []);

  // Sync local display order when the items prop changes (add / remove / remote reorder).
  // While a drag is in progress we must NOT clobber the in-flight order: keep the
  // current order and only append new / drop removed ids. When idle we adopt the
  // canonical server order so reorders made by other members are reflected.
  // Holds a canonical server order that arrived mid-drag; applied once the drag ends.
  const pendingServerOrderRef = useRef<string[] | null>(null);
  const prevItemsRef = useRef(items);
  if (prevItemsRef.current !== items) {
    prevItemsRef.current = items;
    const incoming = items.map((i) => i.id);
    const dragging = activeIdxRef.current >= 0;
    if (dragging) {
      // Don't disturb the in-flight gesture; remember a canonical order that differs
      // and reconcile to it when the drag is released/terminated. A refresh with the
      // same order must not cost the move.
      pendingServerOrderRef.current = incoming.join(',') === order.join(',') ? null : incoming;
    } else {
      pendingServerOrderRef.current = null;
      if (incoming.join(',') !== order.join(',')) {
        setOrder(incoming);
      }
    }
  }

  // Apply any order that arrived while a drag was active (called on drag end).
  const applyPendingOrder = useCallback(() => {
    const pending = pendingServerOrderRef.current;
    pendingServerOrderRef.current = null;
    if (pending) {
      setOrder((cur) => (pending.join(',') !== cur.join(',') ? pending : cur));
    }
  }, []);

  const moving = useRef(false);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const allowed = isOwner && canEdit && !filtered && !saving;
  const sameTime = useCallback((a: number, b: number) => {
    const x = itemMap[order[a]], y = itemMap[order[b]];
    return !!x && !!y && samePlanSlot(x, y);
  }, [itemMap, order]);
  const commitReorder = useCallback(async (from: number, to: number) => {
    if (!allowed || moving.current || !mounted.current || from === to || !sameTime(from, to)) return;
    // Include the whole equal-time group so a third stop with the default
    // position of zero cannot jump ahead of a pair being reordered.
    const ids = order.filter((_, index) => sameTime(from, index));
    const next = ids.slice();
    const target = ids.indexOf(order[to]);
    next.splice(ids.indexOf(order[from]), 1);
    next.splice(target, 0, order[from]);
    moving.current = true;
    setSaving(true);
    try {
      const slots = await reorderTimelineStops(tripId, next);
      if (!mounted.current) return;
      onItemsChanged(prev => {
        const group = prev.filter(row => samePlanSlot(row, itemMap[ids[0]]));
        if (group.length !== ids.length || group.some((row, i) => row.id !== ids[i] ||
            row.sortOrder !== itemMap[row.id].sortOrder || row.tripId !== tripId)) return prev;
        const latest = new Map(group.map(row => [row.id, row]));
        let index = 0;
        return prev.map(row => {
          if (!latest.has(row.id)) return row;
          const position = index++;
          return { ...latest.get(next[position])!, sortOrder: slots[position] };
        });
      });
    } catch {
      if (mounted.current) {
        Alert.alert('Order not confirmed', 'Check the refreshed plan before trying again.');
        onOrderUncertain?.();
      }
    } finally {
      moving.current = false;
      if (mounted.current) setSaving(false);
    }
  }, [allowed, itemMap, onItemsChanged, onOrderUncertain, order, sameTime, tripId]);

  // Read through a ref: a responder replaced during its gesture loses the distance already dragged.
  const latestDrag = useRef({ sameTime, commitReorder });
  React.useLayoutEffect(() => { latestDrag.current = { sameTime, commitReorder }; }, [sameTime, commitReorder]);

  // Build one PanResponder per slot; recreate when order changes so index is correct.
  const panResponders = useMemo(() => {
    if (!allowed) return [];
    return order.map((_, slotIdx) =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
        onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dy) > 4,
        onPanResponderGrant: () => {
          activeIdxRef.current = slotIdx;
          currentDragIdx.current = slotIdx;
          activeAnim.setValue(0);
          forceUpdate((n) => n + 1);
        },
        onPanResponderMove: (_, g) => {
          activeAnim.setValue(g.dy);
          // Compute which slot the card has drifted into
          let accumulated = 0;
          let newSlot = slotIdx;
          if (g.dy > 0) {
            for (let k = slotIdx + 1; k < order.length; k++) {
              accumulated += getEstimatedHeight(order[k]);
              if (g.dy < accumulated - getEstimatedHeight(order[k]) / 2) break;
              newSlot = k;
            }
          } else {
            for (let k = slotIdx - 1; k >= 0; k--) {
              accumulated -= getEstimatedHeight(order[k]);
              if (g.dy > accumulated + getEstimatedHeight(order[k]) / 2) break;
              newSlot = k;
            }
          }
          if (!latestDrag.current.sameTime(slotIdx, newSlot)) newSlot = slotIdx;
          if (newSlot !== currentDragIdx.current) {
            currentDragIdx.current = newSlot;
            forceUpdate((n) => n + 1);
          }
        },
        onPanResponderRelease: () => {
          const from = activeIdxRef.current;
          const to = currentDragIdx.current;
          activeIdxRef.current = -1;
          currentDragIdx.current = -1;
          Animated.timing(activeAnim, {
            toValue: 0, duration: 120, useNativeDriver: true,
          }).start(() => forceUpdate((n) => n + 1));
          if (pendingServerOrderRef.current) {
            applyPendingOrder();
          } else if (from >= 0 && to >= 0) {
            void latestDrag.current.commitReorder(from, to);
          }
          forceUpdate(n => n + 1);
        },
        onPanResponderTerminate: () => {
          activeIdxRef.current = -1;
          currentDragIdx.current = -1;
          activeAnim.setValue(0);
          applyPendingOrder();
          forceUpdate((n) => n + 1);
        },
      }),
    );
  }, [order, allowed, activeAnim, applyPendingOrder, getEstimatedHeight]);

  // Build the visual render list.
  // While dragging to a different slot we:
  //   • Show the dragged card lifted (translateY) and dimmed at its origin slot
  //   • Insert a dashed placeholder at the current target slot so users can see the drop position
  //   • Other items naturally shift to make room for the placeholder
  const activeIdx = activeIdxRef.current;
  const targetIdx = currentDragIdx.current;
  const isDragging = activeIdx >= 0 && activeIdx < order.length;
  const showPlaceholder = isDragging && targetIdx !== activeIdx && targetIdx >= 0;

  type RenderEntry =
    | { kind: 'item'; id: string; slotIdx: number }
    | { kind: 'placeholder'; height: number };

  const renderEntries: RenderEntry[] = [];
  if (!showPlaceholder) {
    order.forEach((id, slotIdx) => renderEntries.push({ kind: 'item', id, slotIdx }));
  } else {
    const draggedHeight = getEstimatedHeight(order[activeIdx]);
    const placeholderBeforeDragged = targetIdx < activeIdx;
    order.forEach((id, slotIdx) => {
      // Insert placeholder before this item when target is above the dragged slot
      if (slotIdx === targetIdx && placeholderBeforeDragged) {
        renderEntries.push({ kind: 'placeholder', height: draggedHeight });
      }
      renderEntries.push({ kind: 'item', id, slotIdx });
      // Insert placeholder after this item when target is below the dragged slot
      if (slotIdx === targetIdx && !placeholderBeforeDragged) {
        renderEntries.push({ kind: 'placeholder', height: draggedHeight });
      }
    });
  }

  return (
    <>
      {renderEntries.map((entry) => {
        if (entry.kind === 'placeholder') {
          return (
            <View key="__drag_placeholder__" style={[dl.placeholder, { height: entry.height }]} />
          );
        }

        const { id, slotIdx } = entry;
        const item = itemMap[id];
        if (!item) return null;
        const isActive = activeIdx === slotIdx;
        const pr = panResponders[slotIdx];
        const card = (
          <PlanItemCard
            key={JSON.stringify([tripId, currentUserId, item.id, item.creatorId, isOwner, canEdit])}
            item={item}
            currentUserId={currentUserId}
            isOwner={isOwner}
            canEdit={canEdit}
            tripId={tripId}
            onPress={onItemPress}
            onOpenLayover={(id) => once(() => router.push(`/layover/${encodeURIComponent(id)}` as any))}
            onEditPress={onEditPress}
            onRemove={onRemove}
            onMarkDone={onMarkDone}
            onMarkTentative={onMarkTentative}
            onEdited={(updated) => onItemsChanged((prev) => prev.map((i) => i.id === updated.id ? updated : i))}
            onMoveToUnscheduled={onMoveToUnscheduled}
            onEarlier={allowed && sameTime(slotIdx, slotIdx - 1) ? () => void commitReorder(slotIdx, slotIdx - 1) : undefined}
            onLater={allowed && sameTime(slotIdx, slotIdx + 1) ? () => void commitReorder(slotIdx, slotIdx + 1) : undefined}
            dragHandlers={sameTime(slotIdx, slotIdx - 1) || sameTime(slotIdx, slotIdx + 1) ? pr?.panHandlers : undefined}
            isDragging={isActive}
          />
        );
        return (
          <Animated.View
            key={id}
            style={isActive
              ? { transform: [{ translateY: activeAnim }], zIndex: 10, opacity: showPlaceholder ? 0.55 : 0.85 }
              : undefined
            }
            onLayout={(e) => {
              itemHeightsRef.current[id] = e.nativeEvent.layout.height;
            }}
          >
            {nowBefore === id ? <NowLine /> : null}
            {id === firstWarnedId && warnedItemRef
              ? <View ref={warnedItemRef}>{card}</View>
              : card
            }
          </Animated.View>
        );
      })}
      {nowBefore === '' ? <NowLine /> : null}
    </>
  );
}

// ── Day group ─────────────────────────────────────────────────────────────────

function DayGroup({
  bucket, tripStartDate, tripId, currentUserId, isOwner, canEdit,
  onItemPress, onEditPress, onItemsChanged, firstWarnedId, warnedItemRef, hideEmptyPlaceholder, categoryFiltered, onOrderUncertain, over,
}: {
  bucket: DayBucket;
  tripStartDate?: string | null;
  tripId: string;
  currentUserId: string;
  isOwner: boolean;
  canEdit: boolean;
  onItemPress: (item: TripPlanItem) => void;
  onEditPress: (item: TripPlanItem) => void;
  onItemsChanged: (updater: (prev: TripPlanItem[]) => TripPlanItem[]) => void;
  firstWarnedId?: string;
  warnedItemRef?: React.RefObject<View | null>;
  hideEmptyPlaceholder?: boolean;
  categoryFiltered?: boolean;
  onOrderUncertain?: () => void; /** This day is over. */ over: boolean;
}) {
  'use no memo'; const label = dayLabel(bucket.key, tripStartDate);

  const handleRemove = (itemId: string) => {
    Alert.alert('Remove item', 'Remove this item from the trip plan?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          try {
            await removePlanItem(tripId, itemId);
            onItemsChanged((prev) => prev.filter((i) => i.id !== itemId));
          } catch (e) {
            Alert.alert('There was a problem', planChangeWords(e, 'Could not remove item. Please try again.'));
          }
        },
      },
    ]);
  };

  const handleMarkDone = async (itemId: string) => {
    try {
      const updated = await updatePlanItem(tripId, itemId, { status: 'done' });
      onItemsChanged((prev) => prev.map((i) => i.id === itemId ? updated : i));
    } catch (e) {
      Alert.alert('There was a problem', planChangeWords(e, 'Could not update item.'));
    }
  };

  const handleMarkTentative = async (itemId: string) => {
    try {
      const updated = await updatePlanItem(tripId, itemId, { status: 'tentative' });
      onItemsChanged((prev) => prev.map((i) => i.id === itemId ? updated : i));
    } catch (e) {
      Alert.alert('There was a problem', planChangeWords(e, 'Could not update item.'));
    }
  };

  const handleMoveToUnscheduled = async (itemId: string) => {
    try {
      const updated = await updatePlanItem(tripId, itemId, { dayDate: null, startsAt: null, endsAt: null });
      onItemsChanged((prev) => prev.map((i) => i.id === itemId ? updated : i));
    } catch (e) {
      Alert.alert('There was a problem', planChangeWords(e, 'Could not update item.'));
    }
  };

  return (
    <View style={dg.group}>
      <View style={dg.header}>
        <Text accessibilityRole="header" style={dg.label}>{label}</Text>
        {bucket.items.length > 0 ? <Text style={dg.count}>{bucket.items.length === 1 ? '1 plan' : `${bucket.items.length} plans`}</Text> : null}
      </View>

      {bucket.items.length === 0 ? (
        hideEmptyPlaceholder ? null : <Text style={dg.emptyDay}>{categoryFiltered ? 'No plans of this kind.' /* the day may have others */ : over ? 'No plans on this day.' /* one may have been moved or taken out */ : 'Nothing planned yet.'}</Text>
      ) : (
        <DraggableItemList
          key={JSON.stringify([tripId, currentUserId, isOwner, canEdit, bucket.key])}
          filtered={!!hideEmptyPlaceholder || !!categoryFiltered}
          onOrderUncertain={onOrderUncertain}
          items={bucket.items}
          tripId={tripId}
          currentUserId={currentUserId}
          isOwner={isOwner}
          canEdit={canEdit}
          onItemPress={onItemPress}
          onEditPress={onEditPress}
          onItemsChanged={onItemsChanged}
          onRemove={handleRemove}
          onMarkDone={handleMarkDone}
          onMarkTentative={handleMarkTentative}
          onMoveToUnscheduled={handleMoveToUnscheduled}
          firstWarnedId={firstWarnedId}
          warnedItemRef={warnedItemRef}
          nowBefore={label === 'Today' && !hideEmptyPlaceholder && !categoryFiltered ? nowPlace(bucket.items) : null}
        />
      )}
    </View>
  );
}

// ── Main export ───────────────────────────────────────────────────────────────

export interface TimelineViewProps {
  buckets: DayBucket[];
  tripStartDate?: string | null; /** Where the trip takes place, "Asia/Tokyo". */ timezone?: string | null;
  tripId: string;
  currentUserId: string;
  isOwner: boolean;
  canEdit: boolean;
  onItemPress: (item: TripPlanItem) => void;
  onEditPress: (item: TripPlanItem) => void;
  onItemsChanged: (updater: (prev: TripPlanItem[]) => TripPlanItem[]) => void;
  firstWarnedId?: string;
  warnedItemRef?: React.RefObject<View | null>;
  /** When true (warnings-only filter active), suppress "Nothing planned yet" placeholders on
   * days that only look empty because their items were filtered out, and show a shown/total hint. */
  showWarningsOnly?: boolean;
  categoryFiltered?: boolean;
  onOrderUncertain?: () => void;
  totalItemsCount?: number; /** The zones of the trip as its plan was sent: a row then says the new hour of its event as the opened stop does. */ tripZones?: TripZones | null;
}
const ZonesOfTrip = createContext<TripZones | null | undefined>(undefined);
export function TimelineView({
  buckets, tripStartDate, timezone, tripId, currentUserId, isOwner, canEdit, onItemPress, onEditPress, onItemsChanged,
  firstWarnedId, warnedItemRef, showWarningsOnly, totalItemsCount, categoryFiltered, onOrderUncertain, tripZones,
}: TimelineViewProps) {
  'use no memo'; // "Now" and "Today" move on by themselves: at the start of the next plan, and when the app comes back.
  useDeadlineClock(buckets.flatMap((b) => b.items).map((item) => { const at = startOf(item); return at === null ? null : new Date(at).toISOString(); }));
  const dayLeft = firstDayLeft(buckets.flatMap((b) => b.items), timezone, Date.now());
  const visibleItemsCount = buckets.reduce((sum, b) => sum + b.items.length, 0);

  if (buckets.length === 0 || buckets.every((b) => b.items.length === 0)) {
    return (
      <View style={tv.empty}>
        <Text style={tv.emptyTitle}>No items for this filter.</Text>
      </View>
    );
  }

  return (
    <ZonesOfTrip.Provider value={tripZones}><View style={tv.wrap}>
      {showWarningsOnly && typeof totalItemsCount === 'number' && (
        <Text style={tv.filterHint}>
          {visibleItemsCount} of {totalItemsCount} item{totalItemsCount === 1 ? '' : 's'} shown, only those with a warning
        </Text>
      )}
      {buckets.map((bucket) => (
        <DayGroup
          key={bucket.key}
          bucket={bucket}
          tripStartDate={tripStartDate}
          tripId={tripId}
          currentUserId={currentUserId}
          isOwner={isOwner}
          canEdit={canEdit}
          onItemPress={onItemPress}
          onEditPress={onEditPress}
          onItemsChanged={onItemsChanged}
          firstWarnedId={firstWarnedId}
          warnedItemRef={warnedItemRef}
          hideEmptyPlaceholder={showWarningsOnly}
          categoryFiltered={categoryFiltered}
          onOrderUncertain={onOrderUncertain} over={bucket.key < dayLeft}
        />
      ))}
    </View></ZonesOfTrip.Provider>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const wb = StyleSheet.create({
  row:   { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4, marginTop: 8 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  text:  { ...tripCard.link, color: brand.strong },
});

/** The line at the left on which the plans of a day hang. */
const RAIL = 14;

const ic = StyleSheet.create({
  row:         { flexDirection: 'row', alignItems: 'stretch', gap: 14 },
  rowDragging: { opacity: 0.85 },
  rail:        { width: RAIL, alignItems: 'center' },
  dot:         { width: RAIL, height: RAIL, borderRadius: RAIL / 2, marginTop: 5, backgroundColor: brand.orange },
  dotDone:     { backgroundColor: brand.ink },
  dotOpen:     { backgroundColor: brand.paper, borderWidth: 3, borderColor: brand.orange },
  track:       { flex: 1, width: 2, marginTop: 6, borderRadius: 1, backgroundColor: brand.line },
  card:        { flex: 1, paddingBottom: 26 },
  pressed:     { opacity: 0.7 },
  time:        { ...voice.card, fontVariant: ['tabular-nums'], color: brand.ink },
  over:        { color: brand.secondary },
  title:       { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink, marginTop: 2 },
  titleAlone:  { ...voice.card, color: brand.ink },
  titleDone:   { textDecorationLine: 'line-through', color: brand.secondary },
  metaText:    tripCard.detail,
  missing:     { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  missingText: { ...tripCard.detail, marginTop: 0, color: brand.strong, fontWeight: '600' },
  tags:        { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 },
  kind:        { flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 4 },
  tag:         { borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: brand.soft },
  tagOpen:     { backgroundColor: brand.tint },
  tagText:     { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  moreBtn:     { height: avatar.s44, width: avatar.s44, marginTop: -8, marginRight: -10, justifyContent: 'center', alignItems: 'center' },
  handle:      { height: avatar.s44, width: avatar.s44, marginRight: -10, justifyContent: 'center', alignItems: 'center' },
  menuOverlay: { flex: 1, backgroundColor: 'rgba(17,17,15,0.5)', justifyContent: 'flex-end' },
  menu:        { maxHeight: '90%', flexGrow: 0, width: '100%', maxWidth: 560, alignSelf: 'center', borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, backgroundColor: brand.paper },
  menuSheet:   { paddingHorizontal: 22, paddingTop: 26, paddingBottom: 36 },
  menuTitle:   { ...voice.section, color: brand.ink, marginBottom: 10 },
  menuItem:    { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 56, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: brand.line },
  menuItemText:{ ...tripCard.title, flex: 1 },
  menuItemHard:{ color: brand.strong },
  menuNote:    { ...tripCard.body, paddingTop: 14 },
  menuCancel:  { alignItems: 'center', justifyContent: 'center', minHeight: 54, borderRadius: 27, marginTop: 20, backgroundColor: brand.soft },
  menuCancelText:{ ...voice.button, color: brand.ink },
});

const nw = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'stretch', gap: 14, minHeight: 40 },
  rail:  { width: RAIL, alignItems: 'center' },
  dot:   { width: RAIL, height: RAIL, borderRadius: RAIL / 2, marginTop: 4, backgroundColor: brand.ink },
  track: { flex: 1, width: 2, marginTop: 6, borderRadius: 1, backgroundColor: brand.line },
  text:  { fontSize: 16, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  line:  { flex: 1, height: 2, borderRadius: 1, marginTop: 10, backgroundColor: brand.ink },
});

const dg = StyleSheet.create({
  group:    { marginTop: 14, marginBottom: 6 },
  header:   { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10, marginBottom: 16 },
  label:    { ...voice.section, color: brand.ink },
  count:    { ...tripCard.detail, marginTop: 0 },
  emptyDay: { ...tripCard.detail, marginTop: -12, marginBottom: 10 },
});

const dl = StyleSheet.create({
  placeholder: {
    marginBottom: 8,
    borderRadius: corner.tile,
    borderWidth: 2,
    borderColor: color.faint,
    borderStyle: 'dashed',
    backgroundColor: brand.soft,
  },
});

const tv = StyleSheet.create({
  wrap:       { paddingHorizontal: SIDE },
  empty:      { paddingHorizontal: SIDE, paddingVertical: 28 },
  emptyTitle: tripCard.title,
  filterHint: { ...tripCard.detail, marginBottom: 4 },
});
