/**
 * Calls in the languages of the app: who is calling, who speaks and who asks to, and the host's menu. "Mute" here is
 * the microphone; the shared word for it means hiding a person's posts, which is another word in Vietnamese.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const person = (userId: string, role: string, more: object = {}) => ({
  userId, role, status: 'joined', joinedAt: '2026-07-19T10:00:00Z', leftAt: null, handRaisedAt: null, name: userId, handle: null, avatarUrl: null, ...more,
});
const PEOPLE = [
  person('Lan', 'host'), person('Minh', 'speaker'), person('Hoa', 'listener', { handRaisedAt: '2026-07-19T10:05:00Z' }),
  person('noname', 'listener', { name: null }),
];
const WORDS = {
  vi: {
    calling: 'Đang gọi…', video: 'Cuộc gọi video đến', from: 'Du khách', group: '2 người', asks: 'Hoa, đang giơ tay, đang nói', speaks: 'Minh, đang nói',
    listeners: 'Người nghe · 2', mute: 'Tắt micrô', menu: 'Quản lý người tham gia này',
  },
  ar: {
    calling: 'جارٍ الاتصال…', video: 'مكالمة فيديو واردة', from: 'مسافر', group: 'شخصان', asks: 'Hoa، اليد مرفوعة، يتحدث الآن', speaks: 'Minh، يتحدث الآن',
    listeners: 'المستمعون · 2', mute: 'كتم الميكروفون', menu: 'إدارة هذا المشارك',
  },
};

describe.each(['vi', 'ar'] as const)('calls in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../IncomingCallScreen.tsx') as typeof import('../IncomingCallScreen.tsx'),
    ...require('../OutgoingCallScreen.tsx') as typeof import('../OutgoingCallScreen.tsx'),
    ...require('../GroupCallScreen.tsx') as typeof import('../GroupCallScreen.tsx'),
    ...require('../EventRoomScreen.tsx') as typeof import('../EventRoomScreen.tsx'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
  }));
  const words = WORDS[locale];
  const nothing = () => {};
  const controls = {
    visible: true, elapsedSec: 65, micMuted: false, speakerOn: true, cameraOn: true,
    onToggleMute: nothing, onToggleSpeaker: nothing, onToggleCamera: nothing, onFlipCamera: nothing, onHangUp: nothing, onMinimize: nothing,
  };

  it('rings, and says who is there', async () => {
    const { IncomingCallScreen, OutgoingCallScreen, GroupCallScreen, render, screen, englishOnScreen } = app();
    const caller = { id: 'u1', name: null, handle: null, avatarUrl: null };
    await render(<>
      <IncomingCallScreen visible info={{ callId: 'c1', callType: 'video', contextType: 'rent_a_buddy', threadId: 't1', caller }}
        onAcceptVoice={nothing} onAcceptVideo={nothing} onDecline={nothing} />
      <OutgoingCallScreen {...controls} phase="outgoing_ringing" isVideo peerName="Lan" peerAvatarUrl={null} />
      <GroupCallScreen {...controls} phase="reconnecting" participants={PEOPLE.slice(0, 2)} participantCount={2} activeSpeakerIds={[]} />
    </>);
    for (const text of [words.video, words.from, words.calling, words.group]) expect(screen.getByText(text)).toBeTruthy();
    expect(englishOnScreen('calls')).toEqual([]);
  });

  it('lets the host turn off a microphone in the room of an event', async () => {
    const { EventRoomScreen, render, screen, fireEvent, englishOnScreen, isolate } = app();
    const { Alert } = require('react-native') as typeof import('react-native');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(nothing);
    const moderation = { promote: jest.fn(), demote: jest.fn(), mute: jest.fn(), remove: jest.fn(), endRoom: jest.fn() };
    try {
      await render(<EventRoomScreen {...controls} phase="connected" participants={PEOPLE} activeSpeakerIds={['Minh', 'Hoa']}
        myRole="host" myUserId="Lan" handRaised={false} onToggleHand={nothing} moderation={moderation} />);
      expect(screen.getByLabelText(words.asks.replace('Hoa', isolate))).toBeTruthy();
      expect(screen.getByText(words.listeners)).toBeTruthy();
      expect(englishOnScreen('calls')).toEqual([]);

      await fireEvent.press(screen.getByLabelText(words.speaks.replace('Minh', isolate)));
      const [title, message, buttons] = alert.mock.calls[0];
      expect([title, message]).toEqual(['Minh', words.menu]);
      buttons!.find(({ text }) => text === words.mute)!.onPress!();
      expect(moderation.mute).toHaveBeenCalledWith('Minh');
    } finally { alert.mockRestore(); }
  });
});
