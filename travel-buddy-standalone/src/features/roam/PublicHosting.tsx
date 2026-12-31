import React, { useCallback, useEffect, useRef, useState } from "react"; import { UNCONFIRMED_CHANGE, errorCopy } from "../../lib/errorCopy.ts";
import { Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { uuid } from "expo-modules-core";
import {
  cohostInvites,
  updateCohost,
  findRoamVenues,
  RoamRefusal, type RoamOuting,
} from "../../services/roamOutings.ts";
import { FieldInput, field } from "../../components/ui/formKit.tsx";
import { RoamButton, roam } from "./roamLook.tsx"; import { datedOutingName } from "./outingNames.ts";
import { Search, UserPlus } from "lucide-react-native";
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
    <View style={{ gap: 10 }}>
      <FieldInput
        draft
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
      <RoamButton
        icon={Search}
        label="Find venues"
        missing={query.trim().length < 2}
        run={() => {
          const v = ++generation.current;
          void findRoamVenues(query, city)
            .then((r) => {
              if (v === generation.current) {
                setPlaces(r.places);
                setMessage(r.places.length ? "" : "No venue with this name was found.");
              }
            })
            .catch(() => {
              if (v === generation.current) setMessage("The venues could not be loaded. Please try again.");
            });
        }}
      />
      {places.map((p) => (
        <RoamButton
          key={p.id}
          label={p.name + " · " + p.city}
          run={() => {
            generation.current++;
            select(p.id);
            setQuery(p.name);
            setPlaces([]);
            setMessage("");
          }}
        />
      ))}
      {!!message && <Text style={roam.strong}>{message}</Text>}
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
    [message, setMessage] = useState(""), name = datedOutingName(row);
  return (
    <View style={roam.panel}>
      <View style={{ gap: 8 }}>
        <Text style={field.label}>Cohost handle</Text>
        <FieldInput
          draft
          accessibilityLabel={["Cohost handle", name].filter(Boolean).join(", ")}
          value={handle}
          onChangeText={setHandle}
          placeholder="@cohost"
          autoCapitalize="none"
          style={{ backgroundColor: "#FFFFFF" }}
        />
      </View>
      <RoamButton
        tone="ink"
        icon={UserPlus}
        label="Invite cohost" spoken={name}
        missing={!handle.trim()}
        run={() => {
          void updateCohost(row.id, {
            id: uuid.v4(),
            checkpoint: row.checkpoint,
            action: "invite",
            handle: handle.trim().replace(/^@/, ""),
          })
            .then(async () => {
              setHandle("");
              setMessage("Invitation sent.");
              await changed().catch(() => {}); // it is sent, also when the list cannot be read
            })
            .catch((e) => setMessage(e instanceof RoamRefusal && e.status === 404 ? "The invitation was not sent. Check the handle and refresh your outings. This person may not be open to it, or the outing may be over." : errorCopy(e, 'The invitation was not sent.', UNCONFIRMED_CHANGE)));
        }}
      />
      {!!message && <Text accessibilityLiveRegion="polite" style={roam.strong}>{message}</Text>}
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
  if (!rows.length && !message) return null;
  return (
    <View style={{ gap: 12 }}>
      {rows.map((r) => (
        <View key={r.id} style={roam.panel}>
          <Text style={roam.title}>
            {r.mine
              ? `The host of the outing at ${r.meeting} asks you to host it together. You could then approve guests and change the meeting.`
              : `You asked @${r.handle} to host the outing at ${r.meeting} with you.`}
          </Text>
          {(r.mine ? (["accept", "close"] as const) : (["close"] as const)).map(
            (action) => (
              <RoamButton
                key={action} spoken={r.mine ? r.meeting : `@${r.handle}, ${r.meeting}`}
                tone={action === "accept" ? "ink" : "paper"}
                wide
                label={
                  action === "accept"
                    ? "Host it together"
                    : r.mine
                      ? "Decline invitation"
                      : "Cancel invitation"
                }
                run={() => {
                  setMessage(""); void updateCohost(r.outing, {
                    id: r.id,
                    checkpoint: r.checkpoint,
                    action,
                  })
                    .then(() => changed().catch(() => setMessage("This was recorded. Refresh your outings to see how they stand.")))
                    .catch((e) => setMessage(errorCopy(e, 'Nothing was changed. Please try again.', UNCONFIRMED_CHANGE)));
                }}
              />
            ),
          )}
        </View>
      ))}
      {!!message && <Text style={roam.strong}>{message}</Text>}
    </View>
  );
}
