import { StyleSheet } from 'react-native';
import { brand, displayText } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';

/**
 * A call has the whole screen, in ink: a face, a name, one line of state and the buttons. The only colours are the two
 * everybody knows from a telephone: green takes the call, red ends it.
 */
export const CALL = { ground: brand.ink, raised: '#26262B', step: '#3A3A41', words: brand.paper, quiet: brand.onInk, take: '#159447', end: '#DC2626', warn: '#FF8A7A', live: '#34D399' } as const;

export const call = StyleSheet.create({
  root: { flex: 1, backgroundColor: CALL.ground, justifyContent: 'space-between', paddingTop: 84, paddingBottom: 40 },
  /** On a wide screen a call keeps the width of a phone. */
  column: { width: '100%', maxWidth: 520, alignSelf: 'center' },
  top: { alignItems: 'center', gap: 6, paddingHorizontal: 24 },
  name: { ...displayText(34), lineHeight: 38, color: CALL.words, textAlign: 'center' },
  room: { ...displayText(34), lineHeight: 38, color: CALL.words },
  quiet: { fontSize: 17, lineHeight: 23, letterSpacing: -0.25, color: CALL.quiet },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 26 },
  status: { fontSize: 18, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3, color: CALL.words, fontVariant: ['tabular-nums'] },

  // The people of a room
  list: { flex: 1, marginTop: 20 },
  listContent: { paddingHorizontal: 24, paddingBottom: 16, gap: 6 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 },
  personName: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: CALL.words },
  ring: { borderRadius: 31, borderWidth: 3, borderColor: 'transparent', padding: 2 },
  ringOn: { borderColor: CALL.live },
  speaking: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.1, color: CALL.live },
  empty: { fontSize: 17, lineHeight: 23, color: CALL.quiet },

  round: { width: avatar.s72, height: avatar.s72, borderRadius: avatar.s72 / 2, alignItems: 'center', justifyContent: 'center' },
  /** The receiver put down. Turned as a box: a browser does not draw a turned icon. */
  down: { transform: [{ rotate: '135deg' }] },
  pressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
});
