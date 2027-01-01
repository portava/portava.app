import React, { useCallback, useRef, useState } from "react";
import { Text, Pressable, StyleSheet, View } from "react-native";
import { Images } from "lucide-react-native";
import { router, useFocusEffect } from "expo-router";
import { searchRoamMedia } from "../../services/roamOutings.ts";
import { brand, voice } from "../../theme/brand.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx";
export function RoamMediaMatches({
  city,
  query,
}: {
  city: string;
  query: string;
}) {
  const [result, setResult] = useState<Awaited<
      ReturnType<typeof searchRoamMedia>
    > | null>(null),
    [limit, setLimit] = useState(3);
  const generation = useRef(0),
    focused = useRef(false);
  const read = useCallback(async () => {
    const v = ++generation.current;
    try {
      const r = await searchRoamMedia(city, query);
      if (focused.current && v === generation.current) {
        setResult(r);
        return r;
      }
    } catch {
      if (focused.current && v === generation.current) setResult(null);
    }
    return null;
  }, [city, query]);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      setResult(null);
      setLimit(3);
      void read();
      const timer = setInterval(() => void read(), 30000);
      return () => {
        focused.current = false;
        generation.current++;
        clearInterval(timer);
      };
    }, [read]),
  );
  if (!result) return null;
  return (
    <View style={s.wrap}>
      {(["direct", "related"] as const).map(
        (k) =>
          result[k].length > 0 && (
            <View key={k}>
              <Text style={s.heading} accessibilityRole="header">
                {k === "direct" ? "Photos and videos that match" : "Related photos and videos"}
              </Text>
              {result[k].slice(0, limit).map((row) => (
                <Pressable
                  key={row.asset}
                  accessibilityRole="link"
                  style={({ pressed }) => [s.row, pressed && s.pressed]}
                  onPress={() => {
                    void read().then((r) => {
                      if (
                        r?.[k].some(
                          (hit) =>
                            hit.asset === row.asset && hit.post === row.post,
                        )
                      )
                        router.push(("/post/" + row.post) as any);
                    });
                  }}
                >
                  <Images size={21} color={brand.ink} strokeWidth={2.2} />
                  <Text style={s.title} numberOfLines={2}>{row.title}</Text>
                </Pressable>
              ))}
            </View>
          ),
      )}
      {Math.max(result.direct.length, result.related.length) > limit && (
        <SmallButton
          label="Show more photos and videos"
          onPress={() => setLimit((n) => n + 3)}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingHorizontal: 20, paddingBottom: 10, gap: 6 },
  heading: { ...voice.card, color: brand.ink, paddingTop: 10, paddingBottom: 4 },
  row: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  title: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: "700", letterSpacing: -0.35, color: brand.ink },
  pressed: { opacity: 0.6 },
});
