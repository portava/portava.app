import React, { useCallback, useRef, useState } from "react";
import { Text, Pressable, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { searchRoamMedia } from "../../services/roamOutings.ts";
import { avatar, color } from "../../theme/tokens.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx"; import { tr } from '../../i18n/index.ts';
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
    <View>
      {(["direct", "related"] as const).map(
        (k) =>
          result[k].length > 0 && (
            <View key={k}>
              <Text>
                {k === "direct" ? tr('gems.directMediaMatches') : tr('gems.relatedMedia')}
              </Text>
              {result[k].slice(0, limit).map((row) => (
                <Pressable
                  key={row.asset}
                  accessibilityRole="link"
                  style={{ minHeight: avatar.s44, justifyContent: "center" }}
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
                  <Text style={{ textDecorationLine: "underline", color: color.deep }}>{row.title}</Text>
                </Pressable>
              ))}
            </View>
          ),
      )}
      {Math.max(result.direct.length, result.related.length) > limit && (
        <SmallButton
          label={tr('gems.showMoreMedia')}
          onPress={() => setLimit((n) => n + 3)}
        />
      )}
    </View>
  );
}
