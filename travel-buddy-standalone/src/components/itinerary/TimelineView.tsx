import React, { useState, useRef, useMemo, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, Modal, Alert, ScrollView, Animated, PanResponder,
} from 'react-native';
import {
  MapPin, Clock, MoreHorizontal, CheckCircle2, Pencil, Trash2, AlertTriangle, Tag, GripVertical, Plane,
} from 'lucide-react-native';
import { router } from 'expo-router';
import { useOncePerVisit } from '../../hooks/useOncePerVisit.ts';
import type { TripPlanItem, TripPlanCategory, TripPlanItemStatus } from '../../types/models.ts';
import { removePlanItem, updatePlanItem, reorderTimelineStops } from '../../features/trips/planning/tripPlan.ts';
import { planChangeWords } from '../../features/trips/planning/planChangeError.ts';
import { closeThenRun } from '../../lib/deferredNavigate.ts';
import { LOCK_LABEL, LOCK_STYLE, STATUS_LABEL } from './LockTypeSelector.tsx';
import { color, space, radius, type as t, dot } from '../../theme/tokens.ts';
import { planDay, planTimeText, samePlanSlot } from '../../lib/planTime.ts'; import { isGemPlanSource } from '../../lib/gemPlanSource.ts'; import { mayChangePlanItem, mayEditPlanItem } from '../../lib/privatePlan.ts'; import { followsLayover, isLayoverPlanSource, ownLayoverOf } from '../../lib/layoverPlanSource.ts'; import { formatISODay } from '../../lib/dateTime/formatters.ts'; import { codeText, formatDate, dayWord, tr } from '../../i18n/index.ts'; import { shownName } from '../../lib/location/shownPlace.ts';

// ── Category / status maps ─────────────────────────────────────────────────────

export const CAT_STYLE: Record<TripPlanCategory, { bg: string; fg: string; label: string }> = {
  accommodation: { bg: '#E2EDF0', fg: color.deep,    label: tr('itinerary.stay') },
  activity:      { bg: '#E3F1EA', fg: color.success, label: tr('itinerary.activity') },
  dining:        { bg: '#FCE9E4', fg: color.signal,  label: tr('itinerary.dining') },
  transport:     { bg: '#EFE7FA', fg: '#7A4DBF',     label: tr('itinerary.transport') },
  free_time:     { bg: '#F5F0E8', fg: '#8B6914',     label: tr('itinerary.freeTime') },
  meeting_point: { bg: '#FFF0D0', fg: '#B07000',     label: tr('itinerary.meetup') },
  layover:       { bg: '#E3F2FD', fg: '#1565C0',     label: tr('layover.layover') },
  other:         { bg: color.haze, fg: color.mute,  label: tr('itinerary.other') },
};

export const STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  confirmed: { bg: '#E3F1EA', fg: color.success },
  tentative: { bg: '#F5F0E8', fg: '#8B6914' },
  done:      { bg: color.haze, fg: color.mute },
  cancelled: { bg: '#FCE9E4', fg: '#B0291A' },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

export function dayLabel(key: string, tripStartDate: string | null | undefined): string {
  if (key === '__unscheduled__') return tr('itinerary.unscheduled');
  const d = new Date(key + 'T00:00:00');
  if (isNaN(d.getTime())) return key;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const ms = d.getTime();
  if (ms === today.getTime()) return dayWord(0);
  if (ms === tomorrow.getTime()) return dayWord(1);
  if (tripStartDate) {
    const start = new Date(tripStartDate + 'T00:00:00');
    if (!isNaN(start.getTime())) {
      const dayNum = Math.round((ms - start.getTime()) / 86_400_000) + 1;
      if (dayNum >= 1) return tr('itinerary.dayWithDate', { number: dayNum, date: formatISODay(key, { month: 'short', day: 'numeric' }) });
    }
  }
  return formatISODay(key, { weekday: 'short', month: 'short', day: 'numeric' });
}

// ── Day bucket type ───────────────────────────────────────────────────────────

export interface DayBucket { key: string; items: TripPlanItem[] }

// ── Warning badge strip ───────────────────────────────────────────────────────

const WARN_SHORT: Record<string, string> = {
  time_overlap:       tr('itinerary.badgeConflict'),
  duplicate:          tr('itinerary.badgeDuplicate'),
  outside_trip_dates: tr('itinerary.badgeOffSchedule'),
  missing_location:   tr('itinerary.badgeNoLocation'),
  // Distinct from missing_location: a location name IS known, it just lacks
  // coordinates to place on the map. Must never share missing_location's text —
  // showing "No location" next to a visible location name is self-contradictory.
  unmapped_location:  tr('itinerary.badgeCantMap'),
  cancelled_source:   tr('itinerary.badgeCancelled'),
};

function WarningBadges({ warnings }: { warnings: string[] }) {
  if (!warnings || warnings.length === 0) return null;
  return (
    <View style={wb.row}>
      {warnings.map((w) => (
        <View key={w} style={wb.badge}>
          <AlertTriangle size={9} color="#B07000" />
          <Text style={wb.text}>{WARN_SHORT[w] ?? codeText(w)}</Text>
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
  const statusStyle = STATUS_STYLE[item.status] ?? STATUS_STYLE.tentative;
  const viewer = { id: currentUserId, isOwner, canEdit }, canAct = mayChangePlanItem(item, viewer), mayEdit = mayEditPlanItem(item, viewer), hasMenu = canAct || !!onEarlier || !!onLater; // "View details" alone is no menu: a tap on the row does that
  const timeStr = planTimeText(item);
  const hasWarnings = item.warnings && item.warnings.length > 0;
  // A row of the viewer's own layover leads into the layover. Its details stay under Options.
  const layover = ownLayoverOf(item, currentUserId);
  // Asked each time the menu opens, because the layover ends on its own.
  const follows = menuOpen && followsLayover(item, currentUserId);

  return (
    <>
      <View style={[ic.row, isDragging && ic.rowDragging]}>
        {canEdit && dragHandlers && (
          <View testID="plan-item-drag-handle" style={ic.handle} {...dragHandlers}>
            <GripVertical size={18} color={isDragging ? color.deep : color.faint} />
          </View>
        )}

        <Pressable
          style={[ic.card, hasWarnings && ic.cardWarn, { flex: 1 }]}
          accessibilityRole="button" accessibilityHint={layover ? tr('itinerary.opensThisLayover') : undefined}
          onPress={() => { if (layover) onOpenLayover(layover); else onPress(item); }}
        >
          <View style={ic.top}>
            <View style={[ic.catBadge, { backgroundColor: cat.bg }]}>
              <Text style={[ic.catText, { color: cat.fg }]}>{cat.label}</Text>
            </View>
            {item.lockType && item.lockType !== 'flexible' && (
              <View style={[ic.lockBadge, { backgroundColor: LOCK_STYLE[item.lockType].bg }]}>
                <Text style={[ic.lockText, { color: LOCK_STYLE[item.lockType].fg }]}>
                  {LOCK_LABEL[item.lockType]}
                </Text>
              </View>
            )}
            {item.sourceType !== 'manual' && item.category !== 'layover' && (
              <View style={ic.sourceBadge}>
                <Tag size={9} color={color.mute} />
                <Text style={ic.sourceText}>{item.sourceType === 'meetup' ? tr('itinerary.meetup') : isGemPlanSource(item.sourceType) ? tr('itinerary.hiddenGem') : isLayoverPlanSource(item.sourceType) ? tr('layover.layover') : tr('itinerary.place')}</Text>
              </View>
            )}
            <View style={{ flex: 1 }} />
            <View style={[ic.statusBadge, { backgroundColor: statusStyle.bg }]}>
              <Text style={[ic.statusText, { color: statusStyle.fg }]}>{STATUS_LABEL[item.status] ?? codeText(item.status)}</Text>
            </View>
            {hasMenu && <View style={{width:20}} />}
          </View>

          <Text style={[ic.title, item.status === 'done' && ic.titleDone]} numberOfLines={2}>
            {shownName(item.title)}
          </Text>

          <WarningBadges warnings={item.warnings ?? []} />

          {(timeStr || item.locationName) && (
            <View style={ic.metaRow}>
              {timeStr && (
                <View style={ic.metaItem}>
                  <Clock size={11} color={color.mute} />
                  <Text style={ic.metaText}>{timeStr}</Text>
                </View>
              )}
              {item.locationName ? (
                <View style={ic.metaItem}>
                  <MapPin size={11} color={color.mute} />
                  <Text style={ic.metaText} numberOfLines={1}>{item.locationName}</Text>
                </View>
              ) : (item.category === 'accommodation' || item.category === 'meeting_point') ? (
                <View style={[ic.metaItem, ic.locationHidden]}>
                  <MapPin size={11} color="#8B6914" />
                  <Text style={ic.locationHiddenText}>{tr('itinerary.locationTbd')}</Text>
                </View>
              ) : null}
            </View>
          )}
        </Pressable>
        {hasMenu && (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('itinerary.optionsFor', { title: shownName(item.title) })}
            hitSlop={4} onPress={() => setMenuOpen(true)} style={ic.moreBtn}>
            <MoreHorizontal size={16} color={color.mute} />
          </Pressable>
        )}
      </View>

      <Modal visible={menuOpen && hasMenu} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable accessible={false} style={ic.menuOverlay} onPress={() => setMenuOpen(false)}>
          <ScrollView style={{ maxHeight: '90%', flexGrow: 0 }} contentContainerStyle={ic.menuSheet}>
            <Text style={ic.menuTitle} numberOfLines={1}>{shownName(item.title)}</Text>

            <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onPress(item); }}>
              <Tag size={16} color={color.deep} />
              <Text style={ic.menuItemText}>{tr('itinerary.viewDetails')}</Text>
            </Pressable>

            {hasMenu && (
              <>
                {mayEdit && <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onEditPress(item); }}>
                  <Pencil size={16} color={color.deep} />
                  <Text style={ic.menuItemText}>{follows ? tr('common.edit') : tr('itinerary.editReschedule')}</Text>
                </Pressable>}

                {onEarlier && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onEarlier(); }}>
                    <Text style={ic.menuItemText}>{tr('itinerary.moveEarlier')}</Text>
                  </Pressable>
                )}
                {onLater && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onLater(); }}>
                    <Text style={ic.menuItemText}>{tr('itinerary.moveLater')}</Text>
                  </Pressable>
                )}

                {follows && layover && (
                  <>
                    <Text style={ic.menuNote}>{tr('itinerary.followsYourLayover')}</Text>
                    <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => closeThenRun(() => setMenuOpen(false), () => onOpenLayover(layover))}>
                      <Plane size={16} color={color.deep} />
                      <Text style={ic.menuItemText}>{tr('itinerary.openThisLayover')}</Text>
                    </Pressable>
                  </>
                )}
                {mayEdit && !follows && planDay(item) && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onMoveToUnscheduled(item.id); }}>
                    <Clock size={16} color={color.mute} />
                    <Text style={ic.menuItemText}>{tr('itinerary.moveToUnscheduled')}</Text>
                  </Pressable>
                )}

                {canAct && !follows && item.status !== 'done' && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onMarkDone(item.id); }}>
                    <CheckCircle2 size={16} color={color.success} />
                    <Text style={ic.menuItemText}>{tr('itinerary.markAsDone')}</Text>
                  </Pressable>
                )}
                {canAct && !follows && item.status !== 'tentative' && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onMarkTentative(item.id); }}>
                    <Clock size={16} color={color.mute} />
                    <Text style={ic.menuItemText}>{tr('itinerary.markAsTentative')}</Text>
                  </Pressable>
                )}

                {canAct && !follows && (
                  <Pressable accessibilityRole="button" style={ic.menuItem} onPress={() => { setMenuOpen(false); onRemove(item.id); }}>
                    <Trash2 size={16} color={color.signal} />
                    <Text style={[ic.menuItemText, { color: color.signal }]}>{tr('itinerary.removeFromPlan')}</Text>
                  </Pressable>
                )}
              </>
            )}

            <Pressable accessibilityRole="button" style={ic.menuCancel} onPress={() => setMenuOpen(false)}>
              <Text style={ic.menuCancelText}>{tr('common.cancel')}</Text>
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
}

function DraggableItemList({
  items, tripId, currentUserId, isOwner, canEdit, filtered, onOrderUncertain,
  onItemPress, onEditPress, onItemsChanged,
  onRemove, onMarkDone, onMarkTentative, onMoveToUnscheduled,
  firstWarnedId, warnedItemRef,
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
        Alert.alert(tr('itinerary.orderNotConfirmed'), tr('itinerary.checkRefreshedPlanBeforeTryingAgain'));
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
            {id === firstWarnedId && warnedItemRef
              ? <View ref={warnedItemRef}>{card}</View>
              : card
            }
          </Animated.View>
        );
      })}
    </>
  );
}

// ── Day group ─────────────────────────────────────────────────────────────────

function DayGroup({
  bucket, tripStartDate, tripId, currentUserId, isOwner, canEdit,
  onItemPress, onEditPress, onItemsChanged, firstWarnedId, warnedItemRef, hideEmptyPlaceholder, categoryFiltered, onOrderUncertain,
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
  onOrderUncertain?: () => void;
}) {
  'use no memo'; const label = dayLabel(bucket.key, tripStartDate);
  const isUnscheduled = bucket.key === '__unscheduled__';

  const handleRemove = (itemId: string) => {
    Alert.alert(tr('itinerary.removeItem'), tr('itinerary.removeItemFromTripPlan'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('common.remove'), style: 'destructive', onPress: async () => {
          try {
            await removePlanItem(tripId, itemId);
            onItemsChanged((prev) => prev.filter((i) => i.id !== itemId));
          } catch (e) {
            Alert.alert(tr('common.error'), planChangeWords(e, tr('itinerary.couldNotRemoveItemPleaseTryAgain')));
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
      Alert.alert(tr('common.error'), planChangeWords(e, tr('itinerary.couldNotUpdateItem')));
    }
  };

  const handleMarkTentative = async (itemId: string) => {
    try {
      const updated = await updatePlanItem(tripId, itemId, { status: 'tentative' });
      onItemsChanged((prev) => prev.map((i) => i.id === itemId ? updated : i));
    } catch (e) {
      Alert.alert(tr('common.error'), planChangeWords(e, tr('itinerary.couldNotUpdateItem')));
    }
  };

  const handleMoveToUnscheduled = async (itemId: string) => {
    try {
      const updated = await updatePlanItem(tripId, itemId, { dayDate: null, startsAt: null, endsAt: null });
      onItemsChanged((prev) => prev.map((i) => i.id === itemId ? updated : i));
    } catch (e) {
      Alert.alert(tr('common.error'), planChangeWords(e, tr('itinerary.couldNotUpdateItem')));
    }
  };

  return (
    <View style={dg.group}>
      <View style={[dg.header, isUnscheduled && dg.headerUnscheduled]}>
        <View style={[dg.dot, isUnscheduled && dg.dotUnscheduled]} />
        <Text style={[dg.label, isUnscheduled && dg.labelUnscheduled]}>{label}</Text>
        <View style={dg.line} />
        <Text style={dg.count}>{bucket.items.length}</Text>
      </View>

      {bucket.items.length === 0 ? (
        hideEmptyPlaceholder ? null : <Text style={dg.emptyDay}>{tr('itinerary.nothingPlannedYet')}</Text>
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
        />
      )}
    </View>
  );
}

// ── Main export ───────────────────────────────────────────────────────────────

export interface TimelineViewProps {
  buckets: DayBucket[];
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
  /** When true (warnings-only filter active), suppress "Nothing planned yet" placeholders on
   * days that only look empty because their items were filtered out, and show a shown/total hint. */
  showWarningsOnly?: boolean;
  categoryFiltered?: boolean;
  onOrderUncertain?: () => void;
  totalItemsCount?: number;
}

export function TimelineView({
  buckets, tripStartDate, tripId, currentUserId, isOwner, canEdit, onItemPress, onEditPress, onItemsChanged,
  firstWarnedId, warnedItemRef, showWarningsOnly, totalItemsCount, categoryFiltered, onOrderUncertain,
}: TimelineViewProps) {
  const visibleItemsCount = buckets.reduce((sum, b) => sum + b.items.length, 0);

  if (buckets.length === 0 || buckets.every((b) => b.items.length === 0)) {
    return (
      <View style={tv.empty}>
        <Text style={tv.emptyTitle}>{tr('itinerary.noItemsFilter')}</Text>
      </View>
    );
  }

  return (
    <View style={tv.wrap}>
      {showWarningsOnly && typeof totalItemsCount === 'number' && (
        <Text style={tv.filterHint}>
          {tr('itinerary.ofItemsShownFilteredWarnings', { count: totalItemsCount, visibleItemsCount })}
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
          onOrderUncertain={onOrderUncertain}
        />
      ))}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const wb = StyleSheet.create({
  row:   { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#FFF3CD', borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2 },
  text:  { fontSize: 10, color: '#8B6914', fontWeight: '600' },
});

const ic = StyleSheet.create({
  row:         { flexDirection: 'row', alignItems: 'stretch', marginBottom: 8 },
  rowDragging: { opacity: 0.85 },
  handle:      { width: 28, justifyContent: 'center', alignItems: 'center', paddingEnd: 2 },
  card:        { backgroundColor: '#fff', borderRadius: radius.lg, padding: 12, borderWidth: 1, borderColor: color.haze, gap: 4 },
  cardWarn:    { borderStartWidth: 4, borderStartColor: '#F59E0B', borderColor: '#F5D77B' },
  top:         { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  catBadge:    { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
  catText:     { fontSize: 10, fontWeight: '700' },
  lockBadge:   { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
  lockText:    { fontSize: 10, fontWeight: '700' },
  sourceBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: color.haze, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2 },
  sourceText:  { fontSize: 10, color: color.mute, fontWeight: '600' },
  statusBadge: { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
  statusText:  { fontSize: 10, fontWeight: '700' },
  moreBtn:     { position: 'absolute', end: 4, top: 4, height: 36, width: 36, justifyContent: 'center', alignItems: 'center' },
  title:       { ...t.body, color: color.ink, fontWeight: '600', lineHeight: 20 },
  titleDone:   { textDecorationLine: 'line-through', color: color.mute },
  metaRow:     { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 2 },
  metaItem:         { flexDirection: 'row', alignItems: 'center', gap: 3 },
  metaText:         { ...t.small, color: color.mute },
  locationHidden:   { backgroundColor: '#FFF8E7', borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2 },
  locationHiddenText: { ...t.small, color: '#8B6914', fontWeight: '500' },
  menuOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' },
  menuSheet:   { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: space.lg, paddingBottom: 36, gap: 4 },
  menuTitle:   { ...t.small, color: color.mute, fontWeight: '600', marginBottom: 8 },
  menuItem:    { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: color.haze },
  menuItemText:{ ...t.body, color: color.ink, flexShrink: 1 },
  menuNote:    { ...t.small, color: color.mute, paddingTop: 11 },
  menuCancel:  { alignItems: 'center', paddingVertical: 12, marginTop: 4 },
  menuCancelText:{ ...t.body, color: color.mute, fontWeight: '600' },
});

const dg = StyleSheet.create({
  group:            { marginBottom: 16 },
  header:           { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  headerUnscheduled:{ opacity: 0.65 },
  dot:              { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: color.deep },
  dotUnscheduled:   { backgroundColor: color.faint },
  label:            { ...t.small, color: color.ink, fontWeight: '700', fontSize: 13 },
  labelUnscheduled: { color: color.mute, fontStyle: 'italic' },
  line:             { flex: 1, height: 1, backgroundColor: color.haze },
  count:            { ...t.small, color: color.faint },
  emptyDay:         { ...t.small, color: color.faint, paddingStart: 18, paddingBottom: 4 },
});

const dl = StyleSheet.create({
  placeholder: {
    marginBottom: 8,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderColor: color.deep,
    borderStyle: 'dashed',
    backgroundColor: 'rgba(30, 90, 120, 0.06)',
  },
});

const tv = StyleSheet.create({
  wrap:       { gap: 0, paddingHorizontal: space.lg },
  empty:      { paddingVertical: 24, alignItems: 'center' },
  emptyTitle: { ...t.small, color: color.faint },
  filterHint: { ...t.small, color: '#8B6914', backgroundColor: '#FFF3CD', borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 8 },
});
