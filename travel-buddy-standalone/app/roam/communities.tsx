import React, { useCallback, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View, Alert } from "react-native";
import { ArrowLeft, RefreshCw, Users } from "lucide-react-native";
import { RoamHeadline, RoamNotice, RoamWaiting, roam } from "../../src/features/roam/roamLook.tsx";
import { TiltName } from "../../src/components/SavedListHead.tsx";
import { EmptyState } from "../../src/components/ui/EmptyState.tsx";
import { brand, corner, voice } from "../../src/theme/brand.ts";
import { mediaReturnHeader } from "../../src/components/ui/RouteBackButton.tsx";
import { Stack, useFocusEffect } from "expo-router";
import { useSession } from "../../src/context/SessionContext";
import { useFeatureFlags } from "../../src/context/FeatureFlagsContext";
import { Button } from "../../src/features/sharedMoments/RoamOutingsPanel";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest"; import { errorCopy } from "../../src/lib/errorCopy.ts";

type Community = {
  id: string;
  name: string;
  published: boolean;
  owned: boolean;
  following: boolean;
};
type Source = { id: string; title: string; attached: boolean };

export default function Communities() {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  return userId && isEnabled("roam_v2_for_you_enabled") ? (
    <Directory key={userId} />
  ) : (
    <View style={roam.page}>
      <Stack.Screen options={mediaReturnHeader("Community follows")} />
      <EmptyState icon={Users} title="Community follows are unavailable." />
    </View>
  );
}

function Directory() {
  const [groups, setGroups] = useState<Community[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [selected, setSelected] = useState<Community | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);
  const request = async (path: string, body?: object) => {
    const signal = active.current?.signal;
    if (!signal || signal.aborted) throw Error("Community access expired.");
    const res = await fetchOwnedApi(
      "/api/roam/communities" + path,
      body ? { method: "POST", body, signal } : { signal },
    );
    if (!res.ok)
      throw Error(
        "", // work() has the words: it knows whether something was to be changed
      );
    const data = await res.json();
    if (signal.aborted) throw Error("Community access expired.");
    return data;
  };
  async function work(task: () => Promise<void>, lost = "This could not be loaded. Please try again.", unanswered?: string) {
    if (active.current) return;
    const ctl = new AbortController();
    active.current = ctl;
    setBusy(true);
    setMessage("");
    try {
      await task();
    } catch (err) {
      if (!ctl.signal.aborted) {
        setGroups([]);
        setSources([]);
        setSelected(null);
        setMore(false);
        setMessage(
          errorCopy(err, lost, unanswered),
        );
      }
    } finally {
      if (active.current === ctl) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  async function load(group: Community | null, after?: string) {
    const suffix = after ? "?after=" + encodeURIComponent(after) : "";
    if (group) {
      const { sources: rows } = (await request(
        "/" + group.id + "/posts" + suffix,
      )) as { sources: Source[] };
      setSources(rows);
      setMore(rows.length === 50);
      setSelected(group);
    } else {
      const { communities: rows } = (await request(suffix)) as {
        communities: Community[];
      };
      setGroups(rows);
      setMore(rows.length === 50);
      setSelected(null);
    }
  }
  useFocusEffect(
    useCallback(() => {
      setGroups([]);
      setSources([]);
      setSelected(null);
      setMore(false);
      void work(() => load(null));
      return () => {
        active.current?.abort();
        active.current = null;
      };
    }, []),
  );
  const change = (group: Community, action: string, post?: string) =>
    work(async () => {
      await request("/" + group.id, { action, ...(post ? { post } : {}) });
      await load(post ? group : null);
    }, "We could not confirm this. Refresh to see how it stands.", "We could not confirm this. Check your connection, then refresh to see how it stands.");
  return (
    <ScrollView style={roam.page} contentContainerStyle={roam.body}>
      <Stack.Screen
        options={mediaReturnHeader(selected ? selected.name : "Community follows")}
      />
      {selected && (
        <Button
          icon={ArrowLeft}
          label="Back to communities"
          disabled={busy}
          run={() => void work(() => load(null))}
        />
      )}
      <View style={roam.words}>{selected ? <TiltName name={selected.name} /> : <RoamHeadline lead="Follow a" accent="community" />}</View>
      {message && <RoamNotice><Text style={roam.strong} accessibilityRole="alert">{message}</Text></RoamNotice>}
      {busy && <RoamWaiting>Loading…</RoamWaiting>}
      {selected
        ? sources.map((post) => (
            <View key={post.id} style={roam.panel}>
              <Text style={roam.title}>{post.title || "Public post"}</Text>
              <Button
                tone={post.attached ? "paper" : "ink"}
                wide={false}
                label={
                  post.attached ? "Remove from community" : "Share to community"
                }
                spoken={post.title || undefined}
                disabled={busy}
                run={() =>
                  void change(
                    selected,
                    post.attached ? "remove" : "attach",
                    post.id,
                  )
                }
              />
            </View>
          ))
        : groups.map((group) => {
            // Your own stand on ink, those you follow or can follow on the soft panel.
            const tone = group.owned ? "dim" : "paper";
            return (
            <View key={group.id} style={[s.group, group.owned && s.owned]}>
              <Text style={[s.name, group.owned && s.onInk]}>{group.name}</Text>
              <View style={roam.acts}>
              {group.published && (
                <Button
                  tone={group.following ? tone : group.owned ? "paper" : "ink"}
                  wide={false}
                  label={group.following ? "Unfollow" : "Follow"}
                  spoken={group.name}
                  disabled={busy}
                  run={() =>
                    void change(group, group.following ? "unfollow" : "follow")
                  }
                />
              )}
              {group.owned && !group.published && (
                <Button
                  tone="main"
                  wide={false}
                  label="Publish this community"
                  spoken={group.name}
                  disabled={busy}
                  run={() => void change(group, "enable")}
                />
              )}
              {group.owned && group.published && (
                <Button
                  tone={tone}
                  label="Manage shared posts"
                  spoken={group.name}
                  disabled={busy}
                  run={() => void work(() => load(group))}
                />
              )}
              {group.owned && group.published && (
                <Button
                  tone={tone}
                  label="Stop publishing and remove followers"
                  spoken={group.name}
                  disabled={busy}
                  run={() =>
                    Alert.alert(
                      `Stop publishing ${group.name}?`,
                      "Nobody else sees it in this list any more, and everyone who follows it stops following it. Your posts stay, but they are no longer shared to it. You can publish it again, but then it starts without followers and without posts.",
                      [
                        { text: "Keep it", style: "cancel" },
                        { text: "Stop publishing", style: "destructive", onPress: () => void change(group, "disable") },
                      ],
                    )
                  }
                />
              )}
              </View>
            </View>
            );
          })}
      {!busy && !message && (selected ? sources : groups).length === 0 && (
        <EmptyState
          icon={Users}
          title={selected
            ? "You have no public post to share yet."
            : "There are no communities here yet."}
        />
      )}
      <View style={roam.acts}>
        {more && (
          <Button
            tone="ink"
            wide={false}
            label="Next page"
            disabled={busy}
            run={() =>
              void work(() =>
                load(selected, (selected ? sources : groups).at(-1)?.id),
              )
            }
          />
        )}
        <Button
          icon={RefreshCw}
          label="Refresh"
          disabled={busy}
          run={() => void work(() => load(selected))}
        />
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  group: { gap: 16, borderRadius: corner.card, backgroundColor: brand.soft, padding: 20 },
  owned: { backgroundColor: brand.ink },
  name: { ...voice.section, color: brand.ink },
  onInk: { color: brand.paper },
});
