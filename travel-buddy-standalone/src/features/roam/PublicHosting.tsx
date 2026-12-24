import React, { useCallback, useEffect, useRef, useState } from "react"; import { errorCopy } from "../../lib/errorCopy.ts";
import { Button, Text, TextInput, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { uuid } from "expo-modules-core";
import {
  cohostInvites,
  updateCohost,
  findRoamVenues,
  type RoamOuting,
} from "../../services/roamOutings.ts"; import { ltrInput } from "../../i18n/direction.ts"; import { isolate, tr } from '../../i18n/index.ts';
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
      <TextInput
        accessibilityLabel={tr('gems.publicVenueName')}
        placeholder={tr('gems.publicVenueNameOptional')}
        value={query}
        onChangeText={(q) => {
          generation.current++;
          setQuery(q);
          setPlaces([]);
          setMessage("");
          select("");
        }}
      />
      <Button
        title={tr('gems.findVenues')}
        disabled={query.trim().length < 2}
        onPress={() => {
          const v = ++generation.current;
          void findRoamVenues(query, city)
            .then((r) => {
              if (v === generation.current) {
                setPlaces(r.places);
                setMessage(r.places.length ? "" : tr('gems.noMatchingVenues'));
              }
            })
            .catch(() => {
              if (v === generation.current) setMessage(tr('gems.venuesUnavailable'));
            });
        }}
      />
      {places.map((p) => (
        <Button
          key={p.id}
          title={isolate(p.name) + " · " + isolate(p.city)}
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
      <TextInput style={ltrInput()}
        value={handle}
        onChangeText={setHandle}
        accessibilityLabel={tr('gems.cohostHandle')}
        placeholder="@cohost"
        autoCapitalize="none"
      />
      <Button
        title={tr('gems.inviteCohost')}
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
              setMessage(tr('gems.invitationSent'));
              await changed();
            })
            .catch((e) => setMessage(errorCopy(e, tr('gems.theInvitationNotSent'))));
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
            {tr('gems.revision', { meeting: r.meeting, checkpoint: r.checkpoint, handle: "@" + r.handle })}
          </Text>
          {(r.mine ? (["accept", "close"] as const) : (["close"] as const)).map(
            (action) => (
              <Button
                key={action}
                title={
                  action === "accept"
                    ? tr('gems.acceptCohostAuthority')
                    : r.mine
                      ? tr('gems.declineInvitation')
                      : tr('gems.cancelInvitation')
                }
                onPress={() => {
                  void updateCohost(r.outing, {
                    id: r.id,
                    checkpoint: r.checkpoint,
                    action,
                  })
                    .then(changed)
                    .catch((e) => setMessage(errorCopy(e, tr('posts.nothingChangedPleaseTryAgain'))));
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
