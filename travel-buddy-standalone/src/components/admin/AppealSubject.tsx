/** What an appeal is about, for the administrator who decides it. A failed read is never told as something that is gone. */
import React from 'react';
import { Text, View } from 'react-native';
import { adminLook as a } from './AdminKit.tsx';
import { PrivatePhotos } from './PrivatePhotos.tsx';
import { fetchAppealedPhotos, type AppealAbout, type QueuedAppeal } from '../../services/appealsAdmin.ts';

const NOT_SHOWN: Record<Exclude<AppealAbout['state'], 'ok'>, string> = {
  not_theirs: 'What it names belongs to somebody else, so it is not shown. An approval would change nothing.',
  not_found: 'It no longer exists.',
  unavailable: 'It could not be read right now. Reload before you decide.',
  unsupported: 'There is nothing to show for this kind of appeal.',
  closed: 'It is about a booking of your own, so it is not shown to you.',
};

export function AppealSubject({ id, targetType, about }: Pick<QueuedAppeal, 'id' | 'targetType' | 'about'>) {
  if (about.state !== 'ok') return <Text style={a.meta}>{NOT_SHOWN[about.state]}</Text>;
  const { title, text, rating, status, photos } = about;
  return (
    <View style={{ gap: 4 }}>
      {title ? <Text style={a.bodyStrong}>{title.replace(/_/g, ' ')}</Text> : null}
      {rating !== null ? <Text style={a.strong}>{rating} of 5 stars</Text> : null}
      {text ? <Text style={a.body} selectable>“{text}”</Text> : null}
      {!title && !text && rating === null ? <Text style={a.meta}>It has no words.</Text> : null}
      {status ? <Text style={a.meta}>Now: {status.replace(/_/g, ' ')}</Text> : null}
      <PrivatePhotos of="appealed" noun={targetType.replace(/_/g, ' ')} id={id} count={photos} load={fetchAppealedPhotos} />
    </View>
  );
}
