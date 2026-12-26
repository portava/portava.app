import { InterruptedRoamActions } from "../../../src/features/roam/InterruptedRoamActions.tsx";
import { GroupRecapMedia } from "../../../src/features/roam/GroupRecapMedia.tsx";
import React, { useCallback, useRef, useState } from "react";
import { ScrollView, Text } from "react-native";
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
import { SmallButton } from "../../../src/components/ui/SmallButton.tsx";
export default function Recap() {
  const { id } = useLocalSearchParams<{ id: string }>(),
    { userId } = useSession();
  return typeof id === "string" && userId ? (
    <Content key={id + userId} id={id} viewer={userId} />
  ) : (
    <ScrollView contentContainerStyle={{ padding: 20 }}>
      <Stack.Screen options={{ title: "Outing recap", headerShown: true }} />
      <Text>Sign in to view this recap.</Text>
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
          if (current) setMessage("Recap unavailable.");
        });
      return () => {
        current = false;
        epoch.current++;
      };
    }, [id]),
  );
  const review = epoch.current;
  const current = () => review === epoch.current;
  async function run(fn: () => Promise<void>) {
    if (busy.current || !current()) return;
    busy.current = true;
    setMessage("");
    try {
      await fn();
    } catch {
      if (current()) {
        setView(null);
        setSources([]);
        setMessage("Reopen this recap to check current access.");
      }
    } finally {
      busy.current = false;
    }
  }
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
      <InterruptedRoamActions />
      <Stack.Screen options={{ title: "Outing recap", headerShown: true }} />
      {view && (
        <GroupRecapMedia id={id} viewer={viewer} canAttach={view.canAttach} />
      )}
      {view?.items.map((x) => (
        <SmallButton
          key={x.id}
          label={`Open ${x.kind} · ${x.audience}`}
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
              else setMessage("This contribution changed. Review the updated recap.");
            })
          }
        />
      ))}
      {view?.canAttach && (
        <SmallButton
          label="Choose my media to contribute"
          onPress={() =>
            void run(async () => {
              const r = await ownedRoamSources();
              if (current()) setSources(r.sources);
            })
          }
        />
      )}
      {view?.canAttach && view.publicAllowed && (
        <SmallButton
          label={sharing ? "Audience: public" : "Audience: outing group"}
          onPress={() => setSharing(!sharing)}
        />
      )}
      {view?.canAttach &&
        sources.flatMap((s) =>
          s.assets.map((a) => (
            <SmallButton
              key={a.id}
              label={`Attach ${a.kind} from ${s.title || s.place} to ${sharing ? "public recap" : "group recap"}`}
              onPress={() =>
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
      {!!message && <Text>{message}</Text>}
    </ScrollView>
  );
}
