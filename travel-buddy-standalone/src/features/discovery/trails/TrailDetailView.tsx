/**
 * One Discovery Trail (owner decision 2026-10-04: Trails are a user-facing
 * feature; `11` §3 actions: view, modules, related, follow, report).
 *
 * WHAT IT WILL NOT DO
 *   Show a score or a count of impressions — the server sends none (`11` §4).
 *   Show Follow as on or off before the server said which.
 *   Draw an unreadable module list as "nothing here".
 *   Report anything the server did not accept: a report is "sent" only on 202.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, Flag, Plus, Route as RouteIcon, WifiOff } from 'lucide-react-native';

import { brand, corner } from '../../../theme/brand.ts'; import { Modal } from '../../../components/ui/Modal.tsx';
import { EDGE, COLUMN, FootButton, PhotoButton, PhotoPage, PhotoPageLoading, PillButton, Section, TicketCard, Words } from '../../../components/place/PhotoPage.tsx'; import { PageProblem } from '../../../components/place/PageProblem.tsx';
import { FormScrollView } from '../../../components/ui/FormScrollView.tsx'; import { ShimmerBox } from '../../../components/ui/ShimmerBox.tsx'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, sheetLook } from '../../../components/ui/SheetParts.tsx';
import { ANY_TRAIL, Notice, StopLine } from './look.tsx'; import { cityPhotoUri } from '../../../lib/visuals/cityPhotos.ts'; import { fetchStop } from './stop.ts';
import { TrailLayoutEditor } from './TrailLayoutEditor.tsx';
import { WholeTrailSelection } from './WholeTrailSelection.tsx';
import { writeFailureText, type ApiRead } from '../shared/discoveryApi.ts';
import { fetchPlaceName, fetchItemTitle } from '../shared/placeNames.ts';
import {
  getTrail, getTrailModules, getRelatedTrails, getTrailFollow, setTrailFollow, followAfter, reportTrail, getMoreTrailContent,
  TRAIL_REPORT_REASONS, type TrailDetail, type TrailModule, type RelatedTrail, type TrailModuleItem, type TrailReportReason,
} from './trailsApi.ts';
import { moduleLabel, REPORT_REASON_LABEL, lifecycleNote, reviewNote, isUnderReview } from './trailModel.ts';
import { useDiscoveryTrailOpen } from '../../../hooks/useDiscoveryTrailOpen.ts';
import { KeyboardSafeScrollView } from '../../../components/ui/KeyboardSafeView.tsx';
import { TrailContributionForm } from './TrailContributionForm.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';

export interface TrailDetailDeps {
  loadTrail?: typeof getTrail;
  loadModules?: typeof getTrailModules;
  loadRelated?: typeof getRelatedTrails;
  loadFollow?: typeof getTrailFollow;
  follow?: typeof setTrailFollow;
  report?: typeof reportTrail;
  loadPlaceName?: typeof fetchPlaceName;
  loadItemTitle?: typeof fetchItemTitle;
  loadMore?: typeof getMoreTrailContent;
}

interface Props extends TrailDetailDeps {
  trailId: string;
  onNavigate: (href: string) => void;
  visible?: boolean;
  onBack?: () => void;
}

export function TrailDetailView(props: Props) {
  return <TrailDetailContent key={props.trailId} {...props} />;
}

function TrailDetailContent({
  trailId, onNavigate, visible = false, onBack = () => returnToPreviousScreen('/trails'),
  loadTrail = getTrail, loadModules = getTrailModules, loadRelated = getRelatedTrails,
  loadFollow = getTrailFollow, follow = setTrailFollow, report = reportTrail, loadPlaceName = fetchStop, loadItemTitle = fetchItemTitle,
  loadMore = getMoreTrailContent,
}: Props) {
  const [detail, setDetail] = useState<ApiRead<TrailDetail> | undefined>(undefined);
  const [modules, setModules] = useState<ApiRead<TrailModule[]> | undefined>(undefined);
  const [related, setRelated] = useState<ApiRead<RelatedTrail[]> | undefined>(undefined);
  const [following, setFollowing] = useState<boolean | 'unknown' | undefined>(undefined);
  const [followBusy, setFollowBusy] = useState(false);
  const [followError, setFollowError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [contributing, setContributing] = useState(false);
  const [reportState, setReportState] = useState<'idle' | 'busy' | 'sent' | string>('idle');
  const generation = useRef(0);
  const followPending = useRef(false);
  const reportPending = useRef(false);
  const morePending = useRef(false);
  const [moreItems, setMoreItems] = useState<TrailModuleItem[]>([]);
  const [moreCursor, setMoreCursor] = useState<string | null | undefined>(undefined);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [layoutRead, setLayoutRead] = useState(0);
  useDiscoveryTrailOpen(trailId, detail?.state === 'ok', visible);

  const run = useCallback(async () => {
    const request = ++generation.current;
    morePending.current = false; setMoreItems([]); setMoreCursor(undefined); setMoreBusy(false); setMoreError(null);
    setDetail(undefined); setModules(undefined); setRelated(undefined); setFollowing(undefined);
    const read = async <T,>(load: () => Promise<ApiRead<T>>, apply: (answer: ApiRead<T>) => void) => {
      let answer: ApiRead<T>;
      try { answer = await load(); }
      catch { answer = { state: 'unavailable', detail: 'Connection interrupted. Please try again.' }; }
      if (request === generation.current) apply(answer);
    };
    // A slow related/follow read must not hold the Trail and its places off screen.
    await Promise.all([
      read(() => loadTrail(trailId, visible), setDetail),
      read(() => loadModules(trailId), setModules),
      read(() => loadRelated(trailId), setRelated),
      read(() => loadFollow(trailId), (f) => setFollowing(f.state === 'ok' ? f.data : 'unknown')),
    ]);
  }, [trailId, visible, loadTrail, loadModules, loadRelated, loadFollow]);

  useEffect(() => { void run(); return () => { generation.current++; }; }, [run]);

  if (detail === undefined) return <PhotoPageLoading testID="trail-loading" onBack={onBack} name="Trail" />;
  if (detail.state !== 'ok') {
    return (
      <PageProblem
        name="Trail" testID="trail-unavailable" icon={detail.state === 'off' ? RouteIcon : WifiOff} onBack={onBack}
        words={detail.state === 'off' ? "Trails aren't available yet." : `This Trail couldn't be loaded. ${errorCopy(detail.detail, '')}`.trim()}
        onRetry={detail.state === 'unavailable' ? () => { void run(); } : undefined} retryTestID="trail-retry"
      />
    );
  }
  const { trail, status } = detail.data;
  // Lead ruling D-66: a Trail under review is its creator's alone — it cannot be followed, reported or linked yet.
  const underReview = isUnderReview(trail.review);

  const toggleFollow = async () => {
    if (typeof following !== 'boolean' || followPending.current) return;
    followPending.current = true;
    const request = generation.current;
    setFollowBusy(true); setFollowError(null);
    try {
      const w = await follow(trailId, !following);
      if (request !== generation.current) return;
      const after = followAfter(w);
      if (after === null) setFollowError(w.state === 'done' ? 'The answer could not be read. Open the Trail again to check.' : writeFailureText(w));
      else setFollowing(after);
    } catch {
      if (request === generation.current) setFollowError('Following could not be updated. Please try again.');
    } finally {
      followPending.current = false;
      if (request === generation.current) setFollowBusy(false);
    }
  };

  const sendReport = async (reason: TrailReportReason) => {
    if (reportPending.current) return;
    reportPending.current = true;
    const request = generation.current;
    setReportState('busy');
    try {
      const w = await report(trailId, reason);
      if (request === generation.current) setReportState(w.state === 'done' ? 'sent' : writeFailureText(w));
    } catch {
      if (request === generation.current) setReportState('The report could not be sent. Please try again.');
    } finally { reportPending.current = false; }
  };

  const showMore = async () => {
    if (morePending.current || moreCursor === null) return;
    morePending.current = true; setMoreBusy(true); setMoreError(null);
    const request = generation.current;
    try {
      const answer = await loadMore(trailId, moreCursor ?? null);
      if (request !== generation.current) return;
      if (answer.state !== 'ok') { setMoreError('More Trail content could not be loaded. Please try again.'); return; }
      if (moreCursor && answer.data.next === moreCursor) { setMoreError('More Trail content could not be loaded. Please try again.'); return; }
      const batch = answer.data.lists.flatMap((list) => [...list.unplaced, ...Object.values(list.byPlace).flat()]);
      setMoreItems((previous) => {
        const seen = new Set([...(modules?.state === 'ok' ? modules.data.flatMap((m) => m.items.map((item) => item.id)) : []), ...previous.map((item) => item.id)]);
        return [...previous, ...batch.filter((item) => { if (seen.has(item.id)) return false; seen.add(item.id); return true; })];
      });
      setMoreCursor(answer.data.next);
    } catch {
      if (request === generation.current) setMoreError('More Trail content could not be loaded. Please try again.');
    } finally {
      if (request === generation.current) { morePending.current = false; setMoreBusy(false); }
    }
  };

  const life = underReview ? null : lifecycleNote(trail.lifecycle);
  const closeReport = () => setReporting(false), closeContribution = () => { setContributing(false); void run(); };
  const line = (items: TrailModuleItem[]) => <StopLine items={items} onNavigate={onNavigate} loadPlaceName={loadPlaceName} loadItemTitle={loadItemTitle} />;
  return (
    <>
      <KeyboardSafeScrollView>
        <PhotoPage
          name={trail.title} city={trail.destination} scene="trail" onBack={onBack}
          above={trail.destination ? <Text style={s.onPhoto}>{trail.destination.charAt(0).toUpperCase() + trail.destination.slice(1)}</Text> : null}
          below={<>
            {status ? <Text style={s.onPhoto} testID="trail-status">{status.charAt(0).toUpperCase() + status.slice(1)}</Text> : null}
            {cityPhotoUri(trail.destination) ? null : <Text style={s.aboutPhoto}>{ANY_TRAIL}</Text>}
          </>}
          buttons={underReview ? null : <PhotoButton icon={Flag} label="Report a problem with this Trail" onPress={() => setReporting(true)} testID="trail-report-open" />}
          Scroller={FormScrollView} scroll={{ testID: 'trail-detail', showsVerticalScrollIndicator: false }}
          foot={underReview ? undefined : (
            <View style={s.foot}>
              {followError ? <Text accessibilityRole="alert" style={s.footWords} testID="trail-follow-error">{followError}</Text> : null}
              {following === 'unknown' ? <Text style={s.footQuiet} testID="trail-follow-unknown">Whether you follow this Trail couldn't be checked.</Text> : null}
              <View style={s.footRow}>
                {following === undefined ? (
                  <View style={s.checking}><ActivityIndicator accessible accessibilityLabel="Checking whether you follow this Trail" size="small" color={brand.ink} /></View>
                ) : following === 'unknown' ? null : (
                  <FootButton
                    tone={following ? 'soft' : 'main'} icon={following ? Check : Plus} label={following ? 'Following' : 'Follow'}
                    accessibilityLabel={following ? 'Unfollow this Trail' : 'Follow this Trail'} selected={following} busy={followBusy} disabled={followBusy}
                    onPress={() => { void toggleFollow(); }} testID="trail-follow"
                  />
                )}
                <FootButton tone="ink" label="Add to Trail" onPress={() => setContributing(true)} testID="trail-contribute" />
              </View>
            </View>
          )}
        >
          <View style={s.about}>
            {trail.description ? <Words>{trail.description}</Words> : null}
            {life ? <Words quiet>{life}</Words> : null}
            {underReview ? <View style={s.review}><Text style={s.reviewText} testID={`trail-review-${trail.review?.state ?? 'unknown'}`}>{reviewNote(trail.review)}</Text></View> : null}
          </View>

          {modules === undefined ? (
            <View testID="trail-modules-loading" accessible accessibilityRole="progressbar" accessibilityLabel="Loading the stops" style={s.waiting}>
              <ShimmerBox width="100%" height={200} borderRadius={corner.tile} /><ShimmerBox width="62%" height={24} borderRadius={10} />
            </View>
          ) : modules.state !== 'ok' ? (
            <Section>
              <Notice
                icon={modules.state === 'off' ? RouteIcon : WifiOff} testID="trail-modules-unavailable"
                text={modules.state === 'off' ? "This Trail's sections aren't available yet." : `This Trail's places and posts couldn't be loaded. ${errorCopy(modules.detail, '')}`.trim()}
                action={modules.state === 'unavailable' ? { label: 'Try again', onPress: () => { void run(); }, testID: 'trail-modules-retry' } : undefined}
              />
            </Section>
          ) : modules.data.every((m) => m.items.length === 0) ? (
            <Section><Notice icon={RouteIcon} testID="trail-modules-empty" text="Nothing has been added to this Trail yet." /></Section>
          ) : (
            modules.data.filter((m) => m.items.length > 0).map((m) => <Section key={m.key} title={moduleLabel(m.key)} testID={`trail-module-${m.key}`}>{line(m.items)}</Section>)
          )}

          {moreItems.length > 0 ? <Section title="More from this Trail" testID="trail-more-content">{line(moreItems)}</Section> : null}
          {modules?.state === 'ok' && moreCursor !== null || moreError ? (
            <View style={s.more}>
              {moreError ? <Text accessibilityRole="alert" style={s.footWords} testID="trail-more-error">{moreError}</Text> : null}
              {modules?.state === 'ok' && moreCursor !== null ? (
                <PillButton label={moreBusy ? 'Loading…' : moreError ? 'Try again' : 'More from this Trail'} busy={moreBusy} disabled={moreBusy} testID="trail-more" onPress={() => { void showMore(); }} />
              ) : null}
            </View>
          ) : null}

          {visible && !underReview ? (
            <View style={s.plan}>
              <WholeTrailSelection key={trailId + '/' + layoutRead} trailId={trailId} />
              <TrailLayoutEditor trailId={trailId} onPublished={() => setLayoutRead(n => n + 1)}/>
            </View>
          ) : null}

          {!underReview && related?.state === 'unavailable' ? (
            <Section title="Related Trails" testID="trail-related-unavailable">
              <View style={s.start}>
                <Words quiet>Related Trails couldn't be loaded.</Words>
                <PillButton label="Try again" testID="trail-related-retry" onPress={() => { void run(); }} />
              </View>
            </Section>
          ) : null}
          {!underReview && related?.state === 'ok' && related.data.length > 0 ? (
            <Section title="Related Trails" testID="trail-related">
              <View style={s.related}>
                {related.data.map((r) => (
                  <TicketCard key={`${r.trail.id}:${r.edgeType}`} icon={RouteIcon} title={r.trail.title} onPress={() => onNavigate(`/trails/${encodeURIComponent(r.trail.id)}`)} testID={`trail-related-${r.trail.id}`} />
                ))}
              </View>
            </Section>
          ) : null}
        </PhotoPage>
      </KeyboardSafeScrollView>

      <Modal visible={contributing && !underReview} transparent animationType="slide" onRequestClose={closeContribution}>
        <KeyboardSafeScrollView style={sheetLook.scrimAround}>
          <View style={sheetLook.page}><SheetHandle /><TrailContributionForm trailId={trailId} onDone={closeContribution} /><SheetEnd /></View>
        </KeyboardSafeScrollView>
      </Modal>

      <Modal visible={reporting} transparent animationType="slide" onRequestClose={closeReport}>
        <View style={sheetLook.scrimAround}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeReport} accessible={false} />
          <View style={sheetLook.page} testID="trail-report-menu">
            <SheetHandle />
            {reportState === 'sent' ? (
              <>
                <SheetMessage icon={Check} title="Thanks, your report was sent." testID="trail-report-sent" />
                <SheetFoot><SheetButton tone="ink" label="Close" onPress={closeReport} /></SheetFoot>
              </>
            ) : (
              <>
                <SheetHeader title="What is wrong?" onClose={closeReport} closeLabel="Close report" />
                {reportState !== 'idle' && reportState !== 'busy' ? <Text accessibilityRole="alert" style={s.sheetWords} testID="trail-report-error">{reportState}</Text> : null}
                {TRAIL_REPORT_REASONS.map((r) => <SheetRow key={r} label={REPORT_REASON_LABEL[r]} onPress={() => { void sendReport(r); }} disabled={reportState === 'busy'} testID={`trail-report-${r}`} />)}
              </>
            )}
            <SheetEnd />
          </View>
        </View>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  onPhoto: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  aboutPhoto: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.paper },
  about: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 24, gap: 10 },
  plan: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },
  review: { borderRadius: corner.ticket, padding: 18, backgroundColor: brand.tint },
  reviewText: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  waiting: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, marginTop: 36, gap: 14 },
  more: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, marginTop: 10, alignItems: 'flex-start', gap: 12 },
  start: { alignItems: 'flex-start', gap: 12 },
  related: { gap: 10 },
  foot: { flex: 1, gap: 8 },
  footRow: { flexDirection: 'row', gap: 10 },
  footWords: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, paddingHorizontal: 6 },
  footQuiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: 6 },
  checking: { flexGrow: 1.5, flexBasis: 0, minHeight: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  sheetWords: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, paddingHorizontal: SHEET_PAD, paddingBottom: 10 },
});
