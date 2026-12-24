/** The rows of the call screens stay on a narrow phone. Node lays nothing out, so the fixed widths in a row are added up. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { CallControls } from '../CallControls.tsx';
import { IncomingCallScreen } from '../IncomingCallScreen.tsx';

const NARROWEST = 360;
const style = (n: any) => (StyleSheet.flatten(n.props.style) ?? {}) as Record<string, any>;
const none = () => {};

it('all six buttons of a video call fit beside each other', async () => {
  await render(<CallControls micMuted={false} cameraOn speakerOn={false} showVideoControls onToggleMute={none} onToggleCamera={none} onFlipCamera={none} onToggleSpeaker={none} onHangUp={none} onMinimize={none} />);
  const buttons = screen.getAllByRole('button'), row = style(buttons[0]!.parent);
  expect(buttons).toHaveLength(6);
  const wide = buttons.reduce((sum, b) => sum + style(b).width, 0) + 5 * (row.gap ?? 0) + 2 * (row.paddingHorizontal ?? 0);
  expect(wide).toBeLessThanOrEqual(NARROWEST);
});

it('a verified caller has the small mark beside the name, not the whole passport card', async () => {
  const caller = { id: 'u2', name: 'Alex Rivera', handle: 'alex_r', avatarUrl: null, verified: true };
  await render(<IncomingCallScreen info={{ callId: 'c1', callType: 'voice', contextType: 'telegraph_dm', threadId: 't1', caller }} visible onAcceptVoice={none} onAcceptVideo={none} onDecline={none} />);
  const words = (n: any): string => (typeof n === 'string' ? n : (n?.children ?? []).map(words).join(' ')), row = screen.getByText('Alex Rivera').parent!;
  expect(words(row).trim()).toBe('Alex Rivera');
  expect(Number(screen.getByLabelText('Verified traveler').props.width)).toBeLessThanOrEqual(22);
});
