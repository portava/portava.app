import React, { useCallback, useRef, useState } from "react";
import { Image, Text, View } from "react-native";
import { Video, ResizeMode } from "expo-av";
import { useFocusEffect } from "expo-router";
import { launchImageLibraryAsync } from "expo-image-picker"; import { phonePicker } from "../../lib/media/phonePicker.ts";
import { uuid } from "expo-modules-core";
import { uploadMedia } from "../../services/media.ts";
import { pendingRoamOwner } from "../../services/roamRecovery.ts"; import { errorCopy } from "../../lib/errorCopy.ts";
import {
  attachGroupUpload,
  groupRecap,
  groupUploads,
  viewGroupUpload,
} from "../../services/roamOutings.ts";
import { dayTime } from "../../lib/dateTime/dayTime.ts";
import { RoamButton, roam } from "./roamLook.tsx";
import { MediaTile, kindWord, tiles } from "./MediaTile.tsx";
import { corner, brand } from "../../theme/brand.ts";
import { ImagePlus, Upload } from "lucide-react-native";
export function GroupRecapMedia({
  id,
  viewer,
  canAttach,
}: {
  id: string;
  viewer: string;
  canAttach: boolean;
}) {
  const [items, setItems] = useState<
      Awaited<ReturnType<typeof groupRecap>>["items"]
    >([]),
    [uploads, setUploads] = useState<Awaited<
      ReturnType<typeof groupUploads>
    > | null>(null);
  const [media, setMedia] = useState<{
      id: string;
      kind: string;
      source: Awaited<ReturnType<typeof viewGroupUpload>>;
    } | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const generation = useRef(0),
    locked = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const g = ++generation.current;
      setMedia(null);
      setUploads(null);
      setItems([]);
      let version = 0;
      const refresh = async () => {
        const request = ++version;
        const rows = await groupRecap(id)
          .then((r) => r.items)
          .catch(() => []);
        if (g !== generation.current || request !== version) return;
        setItems(rows);
        setMedia((open) =>
          open && rows.some((row) => row.id === open.id) ? open : null,
        );
      };
      void refresh();
      const timer = setInterval(() => void refresh(), 15000);
      return () => {
        clearInterval(timer);
        generation.current++;
        setMedia(null);
      };
    }, [id, viewer]),
  );
  async function run(work: (current: () => boolean) => Promise<void>, lost = "We could not confirm this. Look at the photos and videos of your group before you try again.") {
    if (locked.current) return;
    const g = generation.current,
      owner = pendingRoamOwner(viewer),
      current = () => g === generation.current && owner.isCurrent();
    locked.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work(current);
    } catch (e) {
      if (current())
        setMessage(errorCopy(e, lost));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function attach(path: string, current: () => boolean) {
    if (!current()) return;
    await attachGroupUpload(id, uuid.v4(), path, viewer);
    if (!current()) return;
    const r = await groupRecap(id);
    if (current()) {
      setItems(r.items);
      setUploads(null);
      setMessage("Added to the outing group.");
    }
  }
  return (
    <View style={{ gap: 12 }}>
      {items.length > 0 && <Text accessibilityRole="header" style={roam.chapter}>From your group</Text>}
      <View style={tiles.grid}>
      {items.map((item) => (
        <MediaTile
          key={item.id}
          kind={item.kind}
          label={"View group " + kindWord(item.kind)}
          disabled={busy}
          onPress={() =>
            void run(async (current) => {
              const source = await viewGroupUpload(
                id,
                item.id,
                pendingRoamOwner(viewer),
              );
              if (current()) {
                setMedia({ id: item.id, kind: item.kind, source });
              }
            }, "This could not be opened. Please try again.")
          }
        />
      ))}
      </View>
      {media &&
        (media.kind === "image" ? (
          <Image
            source={{ ...media.source, cache: "reload" }}
            accessible accessibilityLabel="Photo from your outing group"
            resizeMode="contain"
            style={{ height: 420, borderRadius: corner.card, backgroundColor: brand.ink }}
          />
        ) : (
          <Video
            source={media.source}
            resizeMode={ResizeMode.CONTAIN}
            useNativeControls
            style={{ height: 420, borderRadius: corner.card, backgroundColor: brand.ink }}
          />
        ))}
      {canAttach && (
        <RoamButton
          wide
          icon={ImagePlus}
          label="Add a photo or video for the group only"
          disabled={busy}
          run={() =>
            void run(async (current) => {
              const r = await groupUploads(id);
              if (current()) setUploads(r);
            }, "Your photos and videos could not be loaded. Please try again.")
          }
        />
      )}
      {canAttach && uploads?.uploadEnabled && (
        <RoamButton
          tone="ink"
          icon={Upload}
          label="Upload from my library to the group"
          disabled={busy}
          run={() =>
            void run(async (current) => {
              const owner = pendingRoamOwner(viewer);
              const pick = await phonePicker(launchImageLibraryAsync({
                mediaTypes: ["images", "videos"],
              }));
              if (!current() || pick.canceled || !pick.assets[0]) return;
              const a = pick.assets[0],
                result = await uploadMedia(
                  {
                    ...a,
                    duration: a.duration == null ? null : a.duration / 1000,
                  },
                  undefined,
                  owner,
                );
              if (!current()) return;
              if (!result.ok || !result.url?.startsWith("post-media/"))
                throw Error(result.message ?? "The upload did not work. Please try again.");
              await attach(result.url.slice("post-media/".length), current);
            })
          }
        />
      )}
      {canAttach &&
        uploads?.items.map((a) => (
          <RoamButton
            key={a.path}
            wide
            disabled={busy}
            label={
              "Attach my " +
              kindWord(a.kind) +
              " · " +
              dayTime(a.created_at)
            }
            run={() => void run((current) => attach(a.path, current))}
          />
        ))}
      {!!message && <Text style={roam.strong} accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
