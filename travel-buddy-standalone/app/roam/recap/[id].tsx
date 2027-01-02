import { InterruptedRoamActions } from "../../../src/features/roam/InterruptedRoamActions.tsx";
import { GroupRecapMedia } from "../../../src/features/roam/GroupRecapMedia.tsx";
import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { Images, ImagePlus, Play, Image as ImageIcon, Globe, Users } from "lucide-react-native";
import {
  router,
  Stack,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";
import { uuid } from "expo-modules-core";
import { useSession } from "../../../src/context/SessionContext.tsx";
import {
  attachRoamMedia,
  ownedRoamSources,
  readRoamRecap,
  type PublicationSource,
} from "../../../src/services/roamOutings.ts";
import { RoamAnswer, RoamButton, RoamHero, roam } from "../../../src/features/roam/roamLook.tsx";
import { MediaTile, kindWord, tiles } from "../../../src/features/roam/MediaTile.tsx"; import { countedAs, keepsRecap, recapGone } from "../../../src/features/roam/recapKept.ts"; import { captureObservedOwnerSnapshot } from "../../../src/services/observedOwnerSnapshot.ts";
import { EmptyState } from "../../../src/components/ui/EmptyState.tsx";
import { brand } from "../../../src/theme/brand.ts";
export default function Recap() {
  const { id } = useLocalSearchParams<{ id: string }>(),
    { userId } = useSession();
  return typeof id === "string" && userId ? (
    <Content key={id + userId} id={id} viewer={userId} />
  ) : (
    <ScrollView style={roam.page} contentContainerStyle={roam.body}>
      <Stack.Screen options={{ title: "Outing recap", headerShown: true }} />
      <EmptyState icon={Images} title="Sign in to view this recap." />
    </ScrollView>
  );
}
function Content({ id, viewer }: { id: string; viewer: string }) {
  const [view, setView] = useState<Awaited<
      ReturnType<typeof readRoamRecap>
    > | null>(null),
    [sources, setSources] = useState<PublicationSource[]>([]),
    [sharing, setSharing] = useState(false),
    [message, setMessage] = useState("");
  const epoch = useRef(0),
    busy = useRef(false),
    intent = useRef({ signature: "", id: "" });
  useFocusEffect(
    useCallback(() => {
      epoch.current++;
      setMessage("");
      let current = true;
      setView(null);
      setSources([]);
      setSharing(false);
      readRoamRecap(id)
        .then((r) => {
          if (current) setView(r);
        })
        .catch(() => {
          if (current) setMessage("This recap could not be loaded.");
        });
      return () => {
        current = false;
        epoch.current++;
      };
    }, [id]),
  );
  const review = epoch.current;
  const current = () => review === epoch.current;
  /** `unread` is said when something could only not be read. Without it something was to be changed, and what stands here may be old. */
  async function run(fn: () => Promise<void>, unread?: string) {
    if (busy.current || !current()) return;
    const owner = captureObservedOwnerSnapshot({ loginOnly: true });
    busy.current = true;
    setMessage("");
    try {
      await fn();
    } catch (err) {
      if (!current()) return;
      if (unread && keepsRecap(err, owner?.ownerId === viewer && owner.isCurrent())) return setMessage(unread);
      setView(null);
      setSources([]);
      setMessage(unread ? recapGone(err) : "We could not confirm this. Open the recap again to see how it stands.");
    } finally {
      busy.current = false;
    }
  }
  return (
    <View style={roam.page}>
      <Stack.Screen options={{ title: "Outing recap", headerShown: true }} />
      <ScrollView>
        <RoamHero scene="friends" lead="After the" accent="outing" share={0.36} />
        <View style={roam.body}>
          <InterruptedRoamActions onAnswer={() => setMessage("")} />
          {!view && !message && <ActivityIndicator accessible accessibilityLabel="Loading the recap" color={brand.ink} />}
          {view && (
            <GroupRecapMedia id={id} viewer={viewer} canAttach={view.canAttach} />
          )}
          {!!view?.items.length && <Text accessibilityRole="header" style={roam.chapter}>Shared from posts</Text>}
          {view && !view.items.length && <Text style={[roam.quiet, roam.words]}>No post has been shared with this recap yet.</Text>}
          <View style={tiles.grid}>
            {view?.items.map((x) => (
              <MediaTile
                key={x.id}
                kind={x.kind}
                label={`Open ${kindWord(x.kind)} · ${x.audience}`}
                onPress={() =>
                  void run(async () => {
                    const fresh = await readRoamRecap(id);
                    if (!current()) return;
                    setView(fresh);
                    if (!fresh.canAttach || !fresh.publicAllowed) setSharing(false);
                    if (!fresh.canAttach) setSources([]);
                    const item = fresh.items.find(r => r.id === x.id);
                    if (item && item.post === x.post && item.asset === x.asset &&
                        item.audience === x.audience && item.kind === x.kind)
                      router.push(("/post/" + item.post) as any);
                    else setMessage("This photo or video was changed or taken away. The recap below is up to date.");
                  }, "This could not be opened. Please try again.")
                }
              />
            ))}
          </View>
          {view?.canAttach && (
            <View style={roam.panel}>
              <RoamButton
                tone="ink"
                icon={ImagePlus}
                label="Add my photos and videos"
                run={() =>
                  void run(async () => {
                    const r = await ownedRoamSources();
                    if (current()) setSources(r.sources);
                  }, "Your photos and videos could not be loaded. Please try again.")
                }
              />
              {view.publicAllowed && (
                <RoamButton
                  wide
                  tone="paper"
                  icon={sharing ? Globe : Users}
                  label={sharing ? "Audience: public" : "Audience: outing group"}
                  run={() => setSharing(!sharing)}
                />
              )}
              {sources.flatMap((s) =>
                s.assets.map((a, i) => (
                  <RoamButton
                    key={a.id}
                    tone="paper"
                    icon={a.kind === "video" ? Play : ImageIcon}
                    label={`Attach ${kindWord(a.kind)}${countedAs(s.assets.map((x) => x.kind), i)} from ${s.title || s.place} to ${sharing ? "public recap" : "group recap"}`}
                    run={() =>
                      void run(async () => {
                        const signature = JSON.stringify([a.id, sharing]);
                        if (intent.current.signature !== signature)
                          intent.current = { signature, id: uuid.v4() };
                        await attachRoamMedia(
                          id,
                          intent.current.id,
                          a.id,
                          sharing ? "public" : "group",
                        );
                        const fresh = await readRoamRecap(id);
                        if (current()) {
                          setSources([]);
                          setSharing(false);
                          setView(fresh);
                        }
                      })
                    }
                  />
                )),
              )}
            </View>
          )}
        </View>
      </ScrollView>
      {!!message && <RoamAnswer>{message}</RoamAnswer>}
    </View>
  );
}
