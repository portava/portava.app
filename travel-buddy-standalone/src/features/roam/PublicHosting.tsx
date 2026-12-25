import React, { useCallback, useEffect, useRef, useState } from "react"; import { errorCopy } from "../../lib/errorCopy.ts";
import { Text, View } from "react-native";
import { TextBox } from "../../components/ui/TextBox.tsx";
import { useFocusEffect } from "expo-router";
import { uuid } from "expo-modules-core";
import {
  cohostInvites,
  updateCohost,
  findRoamVenues,
  type RoamOuting,
} from "../../services/roamOutings.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx";
export function VenueChoice({
  city,
  select,
}: {
  city?: string;
  select: (id: string) => void;
}) {
  const [query, setQuery] = useState(""),
    [places, setPlaces] = useState<
      Awaited<ReturnType<typeof findRoamVenues>>["places"]
    >([]),
    [message, setMessage] = useState("");
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  return (
    <View>
      <TextBox
        accessibilityLabel="Public venue name"
        placeholder="Public venue name (optional)"
        value={query}
        onChangeText={(q) => {
          generation.current++;
          setQuery(q);
          setPlaces([]);
          setMessage("");
          select("");
        }}
      />
      <SmallButton
        label="Find venues"
        disabled={query.trim().length < 2}
        onPress={() => {
          const v = ++generation.current;
          void findRoamVenues(query, city)
            .then((r) => {
              if (v === generation.current) {
                setPlaces(r.places);
                setMessage(r.places.length ? "" : "No matching venues.");
              }
            })
            .catch(() => {
              if (v === generation.current) setMessage("Venues unavailable.");
            });
        }}
      />
      {places.map((p) => (
        <SmallButton
          key={p.id}
          label={p.name + " · " + p.city}
          onPress={() => {
            generation.current++;
            select(p.id);
            setQuery(p.name);
            setPlaces([]);
            setMessage("");
          }}
        />
      ))}
      {!!message && <Text>{message}</Text>}
    </View>
  );
}
export function InviteCohost({
  row,
  changed,
}: {
  row: RoamOuting;
  changed: () => Promise<void>;
}) {
  const [handle, setHandle] = useState(""),
    [message, setMessage] = useState("");
  return (
    <View>
      <TextBox
        value={handle}
        onChangeText={setHandle}
        label="Cohost handle"
        placeholder="@cohost"
        autoCapitalize="none"
      />
      <SmallButton
        label="Invite cohost"
        disabled={!handle.trim()}
        onPress={() => {
          void updateCohost(row.id, {
            id: uuid.v4(),
            checkpoint: row.checkpoint,
            action: "invite",
            handle: handle.trim().replace(/^@/, ""),
          })
            .then(async () => {
              setHandle("");
              setMessage("Invitation sent.");
              await changed();
            })
            .catch((e) => setMessage(errorCopy(e, 'The invitation was not sent.')));
        }}
      />
      {!!message && <Text>{message}</Text>}
    </View>
  );
}
export function CohostInvitations({
  changed,
  revision,
}: {
  changed: () => Promise<void>;
  revision: number;
}) {
  "use no memo"; const [rows, setRows] = useState<
      Awaited<ReturnType<typeof cohostInvites>>["invites"]
    >([]),
    [message, setMessage] = useState("");
  useFocusEffect(
    useCallback(() => {
      let active = true;
      setRows([]);
      void cohostInvites()
        .then((r) => {
          if (active) setRows(r.invites);
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }, [revision]),
  );
  return (
    <View>
      {rows.map((r) => (
        <View key={r.id}>
          <Text>
            {r.mine
              ? `@${r.handle} asks you to host the outing at ${r.meeting} together. You could then approve guests and change the meeting.`
              : `You asked @${r.handle} to host the outing at ${r.meeting} with you.`}
          </Text>
          {(r.mine ? (["accept", "close"] as const) : (["close"] as const)).map(
            (action) => (
              <SmallButton
                key={action}
                label={
                  action === "accept"
                    ? "Host it together"
                    : r.mine
                      ? "Decline invitation"
                      : "Cancel invitation"
                }
                onPress={() => {
                  void updateCohost(r.outing, {
                    id: r.id,
                    checkpoint: r.checkpoint,
                    action,
                  })
                    .then(changed)
                    .catch((e) => setMessage(errorCopy(e, 'Nothing was changed. Please try again.')));
                }}
              />
            ),
          )}
        </View>
      ))}
      {!!message && <Text>{message}</Text>}
    </View>
  );
}
