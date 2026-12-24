import React, { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { mediaReturnHeader } from "../../src/components/ui/RouteBackButton.tsx";
import { Stack, router, useFocusEffect } from "expo-router";
import { useFeatureFlags } from "../../src/context/FeatureFlagsContext";
import { useSession } from "../../src/context/SessionContext";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest"; import { formatDateTime, tr } from '../../src/i18n/index.ts'; import { failureWords } from '../../src/lib/failureWords.ts'; import { roamWord } from '../../src/features/roam/roamWords.ts';

const labels = {
  meeting_point: tr('gems.meetingUpdated'),
  join_decision: tr('gems.partyDecision'),
  mention: tr('gems.mentionNotice'),
  reply: tr('gems.replyNotice'),
  album: tr('gems.outingAlbumUpdated'),
  // The two notices the owner added on 2026-12-22 (texts decided 2026-12-23).
  hosts_changed: tr('gems.hostsChangedConfirmAgain'),
  request_expired: tr('gems.requestNotSent'),
  request_revoked: tr('gems.requestStopped'),
  request_unfinished: tr('gems.requestNotCompleted'),
  request_review: tr('gems.requestNeedsACheck'),
  group_request_stopped: tr('gems.groupRequestStopped'),
};
/** The one line under a label that says what happened and what to do. Older topics have none. */
const explanations: Partial<Record<keyof typeof labels, string>> = {
  hosts_changed: tr('gems.theHostsOutingChangedEveryoneGroupMust'),
  request_expired: tr('gems.yourRequestJoinNotSentTimeSo'),
  request_revoked: tr('gems.theHostsTripsCoordinatorChangedBefore'),
  request_review: tr('gems.yourRequestJoinStoppedPartWayWe'),
  request_unfinished: tr('gems.yourRequestJoinNotCompletedOpenOuting'),
  group_request_stopped: tr('gems.yourGroupsRequestJoinOutingStoppedOpen'),
};
type Notice = {
  id: string;
  object: string;
  topic: keyof typeof labels;
  sent: string;
  kind: "post" | "outing";
};
type Detail = { meeting: string; checkpoint: number; state: string | null };

export default function Activity() {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  return userId && isEnabled("roam_activity_enabled") ? (
    <Inbox key={userId} />
  ) : (
    <View style={{ padding: 18 }}>
      <Stack.Screen options={mediaReturnHeader(tr('gems.roamActivity'))} />
      <Text>{tr('gems.roamActivityIsUnavailable')}</Text>
    </View>
  );
}

function Inbox() {
  const [items, setItems] = useState<Notice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  const active = useRef<AbortController | null>(null);
  const read = useCallback(async (next?: string | null, notice?: string) => {
    active.current?.abort();
    const ctl = new AbortController();
    active.current = ctl;
    setBusy(true);
    setMessage("");
    setDetail(null);
    if (!notice) {
      setItems([]);
      setCursor(null);
    }
    const query = notice
      ? "?notice=" + encodeURIComponent(notice)
      : next
        ? "?cursor=" + encodeURIComponent(next)
        : "";
    try {
      const res = await fetchOwnedApi("/api/roam/activity" + query, {
        signal: ctl.signal,
      });
      if (!res.ok)
        throw Error(
          res.status === 404
            ? tr('gems.thisActivityNoLongerAvailable')
            : tr('gems.couldNotCheckActivityRefreshTryAgain'),
        );
      const data = await res.json();
      if (ctl.signal.aborted) return;
      if (!notice) {
        setItems(data.items);
        setCursor(data.nextCursor);
        return;
      }
      if (data.detail) setDetail(data.detail);
      else if (data.item.kind === "post")
        router.push(("/post/" + data.item.object) as never);
      else router.push(("/roam/recap/" + data.item.object) as never);
    } catch (err) {
      if (!ctl.signal.aborted) {
        setItems([]);
        setCursor(null);
        setMessage(
          err instanceof Error ? failureWords(err.message) : tr('gems.couldNotCheckActivity'),
        );
      }
    } finally {
      if (!ctl.signal.aborted) setBusy(false);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void read();
      return () => {
        active.current?.abort();
      };
    }, [read]),
  );
  return (
    <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
      <Stack.Screen options={mediaReturnHeader(tr('gems.roamActivity'))} />
      <Pressable accessibilityRole="button" onPress={() => router.push("/roam/calendar" as never)}>
        <Text>{tr('gems.openRoamCalendar')}</Text>
      </Pressable>
      {busy && <Text>{tr('gems.checkingActivity')}</Text>}
      {message && <Text accessibilityRole="alert">{message}</Text>}
      {!busy && !message && items.length === 0 && (
        <Text>
          {cursor ? tr('gems.noCurrentNoticesPage') : tr('gems.noCurrentActivity')}
        </Text>
      )}
      {detail && (
        <View>
          <Text>{detail.meeting}</Text>
          <Text>
            {detail.state ? tr('gems.meetingRevisionState', { checkpoint: detail.checkpoint, state: roamWord(detail.state) }) : tr('gems.meetingRevision', { checkpoint: detail.checkpoint })
}
          </Text>
        </View>
      )}
      {items.map((item) => (
        <Pressable
          accessibilityRole="button"
          key={item.id}
          disabled={busy}
          onPress={() => void read(null, item.id)}
        >
          <Text>{labels[item.topic] ?? tr('gems.roamActivity')}</Text>
          {explanations[item.topic] ? <Text>{explanations[item.topic]}</Text> : null}
          <Text>{formatDateTime(item.sent)}</Text>
        </Pressable>
      ))}
      {cursor && (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => void read(cursor)}
        >
          <Text>{tr('gems.nextActivity')}</Text>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => void read()}
      >
        <Text>{tr('common.refresh')}</Text>
      </Pressable>
    </ScrollView>
  );
}
