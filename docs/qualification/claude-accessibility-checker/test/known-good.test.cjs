'use strict';
/** Unedited copies of controls the app already gets right must pass. Deliberately broken copies must not. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scan, broken, cleanup, of, FIX, SNAPSHOT } = require('./helpers.cjs');
test.after(cleanup);

const ROW = 'src/components/PostActionRow.tsx', SHEET = 'src/components/ui/PortavaSheet.tsx', VOICE = 'src/features/telegraph/voice/VoiceMessagePlayer.tsx', SCREEN = 'app/messages/[id].tsx';

test('the copies still match the snapshot', { skip: !fs.existsSync(SNAPSHOT) && 'no snapshot here' }, () => {
  for (const f of [ROW, SHEET, VOICE, 'src/theme/tokens.ts']) assert.equal(fs.readFileSync(path.join(FIX, 'known-good', f), 'utf8'), fs.readFileSync(path.join(SNAPSHOT, f), 'utf8'), f);
});
test('action row, shared sheet and voice player pass as they are', () => {
  const r = scan('known-good');
  assert.equal(r.controls.length, 5);
  for (const c of r.controls) assert.deepEqual([c.component, c.class, c.flags], [c.component, 'covered', []]);
});
test('broken copy: action row without its label', () => {
  const r = scan(broken('known-good', [[ROW, '      accessibilityLabel={actionAccessibilityLabel(accessibilityLabel, count)}\n', '']]));
  assert.ok(of(r, 'PostActionGroup')[0].flags.some((f) => /unnamed/.test(f)), of(r, 'PostActionGroup')[0].flags.join());
  assert.equal(r.dropped.length, 1, 'the caller\'s label now goes nowhere');
});
test('broken copy: action row without its role', () => {
  const r = scan(broken('known-good', [[ROW, '      accessibilityRole="button"\n', '']]));
  assert.deepEqual(of(r, 'PostActionGroup')[0].flags, ['missing-role']);
});
test('broken copy: voice player play button without its label', () => {
  const src = fs.readFileSync(path.join(FIX, 'known-good', VOICE), 'utf8');
  const label = /accessibilityLabel=\{[^}]*Pause voice message[^}]*\}/.exec(src)[0];
  const r = scan(broken('known-good', [[VOICE, label, '']]));
  assert.equal(of(r, 'VoiceMessagePlayer').filter((c) => c.flags.includes('unnamed')).length, 1);
});
test('broken copy: a message bubble put around the voice player', () => {
  const r = scan(broken('known-good', [[SCREEN, '<VoiceMessagePlayer {...p.voice} />', '<Pressable onLongPress={p.menu}><VoiceMessagePlayer {...p.voice} /></Pressable>'], [SCREEN, "import { View, Text } from", "import { View, Text, Pressable } from"]]));
  assert.ok(of(r, 'VoiceMessagePlayer').every((c) => c.flags.includes('swallowed-by-wrapper')));
});
test('broken copy: sheet content moved inside the backdrop', () => {
  const r = scan(broken('known-good', [[SCREEN, '<Text>Options</Text>', '<Pressable accessibilityRole="button" onPress={p.close}><Text>Report</Text></Pressable>'], [SCREEN, "import { View, Text } from", "import { View, Text, Pressable } from"],
    [SHEET, 'testID={testID ? `${testID}-backdrop` : undefined}\n      />', 'testID={testID ? `${testID}-backdrop` : undefined}\n      >{sheet}</Pressable>']]));
  assert.ok(r.controls.find((c) => c.name?.texts.includes('Report')).flags.includes('swallowed-by-wrapper'));
});
