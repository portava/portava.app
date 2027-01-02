/**
 * Start a Discovery Trail (`11` §3 action: propose; `02` §5–§6).
 *
 * A proposal the catalogue refuses (§5's checks) is not an error: the screen
 * says which check refused it and, when the server suggests a parent (§6),
 * offers to propose it again as a sub-Trail of that parent. Nothing is shown as
 * created until the server answered 201 with the Trail.
 */
import React, { useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';

import { brand, corner, voice } from '../../../theme/brand.ts'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { Field, FormPage, GoOn } from '../../../components/place/FormPage.tsx'; import { FieldInput } from '../../../components/ui/formKit.tsx'; import { PillButton, Words } from '../../../components/place/PhotoPage.tsx';
import { proposeTrail, type ProposeResult, type Trail } from './trailsApi.ts';
import { canonicalCheckCopy } from './trailModel.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

interface Props {
  initialDestination?: string | null;
  onCreated: (trail: Trail) => void;
  propose?: typeof proposeTrail;
  onBack?: () => void;
}

export function TrailCreateForm({ initialDestination = null, onCreated, propose = proposeTrail, onBack = () => returnToPreviousScreen('/trails') }: Props) {
  const [title, setTitle] = useState('');
  const [destination, setDestination] = useState(initialDestination ?? '');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProposeResult | null>(null);

  const valid = title.trim().length >= 2 && title.trim().length <= 120;

  const submit = async (parentTrailId: string | null) => {
    if (!valid) return;
    setBusy(true); setResult(null);
    const r = await propose({ title, destination, description, parentTrailId });
    setBusy(false);
    if (r.state === 'created') onCreated(r.trail);
    else setResult(r);
  };

  return (
    <FormPage
      title="Start a Trail" testID="trail-create" onBack={onBack}
      foot={<GoOn label="Start this Trail" onPress={() => { void submit(null); }} disabled={!valid || busy} busy={busy} testID="trail-create-submit" />}
    >
      {result?.state === 'canonicalization_refused' ? (
        <View style={s.refused} accessibilityRole="alert" testID="trail-create-refused">
          <Text style={s.title}>This Trail can't be started as it is.</Text>
          {result.checks.length > 0
            ? result.checks.map((c, i) => <Words key={`${c.check}:${i}`}>{canonicalCheckCopy(c.check)}</Words>)
            : <Words>It overlaps the Trails that already exist.</Words>}
          {result.suggestedParentTrailId ? (
            <View style={s.start}><PillButton tone="ink" label="Start it inside the existing Trail instead" onPress={() => { void submit(result.suggestedParentTrailId); }} disabled={busy} testID="trail-create-as-child" /></View>
          ) : null}
        </View>
      ) : result?.state === 'refused' ? (
        <View style={s.refused} accessibilityRole="alert"><Words testID="trail-create-error">{errorCopy(result.detail, 'This Trail could not be started.')}</Words></View>
      ) : result?.state === 'unavailable' ? (
        <View style={s.refused} accessibilityRole="alert"><Words testID="trail-create-error">We could not confirm that this Trail was started. Look for it under Trails before you try again. {errorCopy(result.detail, '')}</Words></View>
      ) : null}

      <Field label="Trail name" error={!valid && title.length > 0 ? 'A Trail name needs 2 to 120 characters.' : null}>
        <FieldInput wrong={!valid && title.length > 0} value={title} onChangeText={setTitle} placeholder="e.g. Kyoto Hidden Temples" maxLength={120} accessibilityLabel="Trail name" testID="trail-create-title" />
      </Field>
      <Field label="City" note="optional">
        <FieldInput value={destination} onChangeText={setDestination} placeholder="e.g. Kyoto" maxLength={120} accessibilityLabel="City" testID="trail-create-destination" />
      </Field>
      <Field label="What is this Trail about?" note="optional">
        <FieldInput value={description} onChangeText={setDescription} multiline maxLength={2000} accessibilityLabel="Description" testID="trail-create-description" />
      </Field>
    </FormPage>
  );
}

const s = StyleSheet.create({
  refused: { marginTop: 22, gap: 8, borderRadius: corner.card, padding: 20, backgroundColor: brand.tint },
  title: { ...voice.card, color: brand.ink },
  start: { alignItems: 'flex-start', marginTop: 10 },
});
