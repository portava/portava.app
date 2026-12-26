import React, { useCallback, useRef, useState } from "react";
import { ScrollView, Text, View, Alert } from "react-native";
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
    <View style={{ padding: 18 }}>
      <Stack.Screen options={mediaReturnHeader("Community follows")} />
      <Text>Community follows are unavailable.</Text>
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
        "Community access could not be checked. Refresh to try again.",
      );
    const data = await res.json();
    if (signal.aborted) throw Error("Community access expired.");
    return data;
  };
  async function work(task: () => Promise<void>) {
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
          errorCopy(err, "Refresh to try again."),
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
    });
  return (
    <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
      <Stack.Screen
        options={mediaReturnHeader(selected ? selected.name : "Community follows")}
      />
      {selected && (
        <Button
          label="Back to communities"
          disabled={busy}
          run={() => void work(() => load(null))}
        />
      )}
      {message && <Text accessibilityRole="alert">{message}</Text>}
      {busy && <Text>Loading…</Text>}
      {selected
        ? sources.map((post) => (
            <View key={post.id}>
              <Text>{post.title || "Public post"}</Text>
              <Button
                label={
                  post.attached ? "Remove from community" : "Share to community"
                }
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
        : groups.map((group) => (
            <View key={group.id}>
              <Text>{group.name}</Text>
              {group.published && (
                <Button
                  label={group.following ? "Unfollow" : "Follow"}
                  disabled={busy}
                  run={() =>
                    void change(group, group.following ? "unfollow" : "follow")
                  }
                />
              )}
              {group.owned && !group.published && (
                <Button
                  label="Enable community publishing"
                  disabled={busy}
                  run={() => void change(group, "enable")}
                />
              )}
              {group.owned && group.published && (
                <Button
                  label="Manage shared posts"
                  disabled={busy}
                  run={() => void work(() => load(group))}
                />
              )}
              {group.owned && group.published && (
                <Button
                  label="Stop publishing and remove subscriptions"
                  disabled={busy}
                  run={() =>
                    Alert.alert(
                      `Stop publishing ${group.name}?`,
                      "Nobody can see it in the list any more, and everyone who follows it stops following it. You can publish it again, but they have to follow it again themselves.",
                      [
                        { text: "Keep it", style: "cancel" },
                        { text: "Stop publishing", style: "destructive", onPress: () => void change(group, "disable") },
                      ],
                    )
                  }
                />
              )}
            </View>
          ))}
      {!busy && !message && (selected ? sources : groups).length === 0 && (
        <Text>
          {selected
            ? "No public posts available."
            : "No public communities available."}
        </Text>
      )}
      {more && (
        <Button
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
        label="Refresh"
        disabled={busy}
        run={() => void work(() => load(selected))}
      />
    </ScrollView>
  );
}
