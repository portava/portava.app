/**
 * What a person gave with an appeal, for an administrator: a photo, which opens on request (PrivatePhotos.tsx), or a web
 * link. A link leads to a page that the person chose. It is shown in full with the host it leads to, nothing loads it
 * here, and it opens in the browser only when the administrator presses it.
 */
import React, { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { ArrowUpRight } from 'lucide-react-native';
import { AdminButton, adminLook as a } from './AdminKit.tsx';
import { PrivatePhotos } from './PrivatePhotos.tsx';
import { fetchAppealPhotos, type QueuedAppeal } from '../../services/appealsAdmin.ts';

export function AppealEvidence({ appeal }: { appeal: Pick<QueuedAppeal, 'id' | 'evidence'> }) {
  const [failed, setFailed] = useState(false);
  const { id, evidence } = appeal;
  if (evidence.kind === 'photo') return <PrivatePhotos of="appeal" id={id} count={1} load={fetchAppealPhotos} />;
  if (evidence.kind !== 'link') return <Text style={a.meta}>{evidence.kind === 'none' ? 'No evidence was given.' : 'The evidence is neither a photo nor a web link, so it is not shown.'}</Text>;
  return (
    <View style={s.box}>
      <Text style={[a.meta, s.link]} selectable testID={`appeal-link-${id}`}>{evidence.url}</Text>
      <AdminButton label={`Open the link on ${evidence.host}`} icon={ArrowUpRight} role="link" testID={`appeal-open-link-${id}`}
        onPress={() => { setFailed(false); Promise.resolve(Linking.openURL(evidence.url)).catch(() => setFailed(true)); }} />
      {failed ? <Text style={a.error} accessibilityRole="alert">The link could not be opened.</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  box: { gap: 8, alignItems: 'flex-start' },
  link: { alignSelf: 'stretch' }, // as wide as the card and no wider, so that a long address breaks
});
