/**
 * Alert.alert is an empty function in react-native-web, so what was asked or told
 * with it was never seen in a browser. app/_layout.tsx puts a dialog of the app in
 * its place, for every notice and every question; that it does is checked first,
 * and the dialog itself in components/__tests__/WebAlertHost.webrender.test.tsx.
 * In the files below every notice (an alert without buttons of its own) goes
 * through showAlert, which is also seen where that dialog is not mounted.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import ts from 'typescript';

const FILES = [
  'app/(tabs)/trips.tsx',
  'app/circle-context-settings.tsx',
  'app/circle-presence.tsx',
  'app/circle.tsx',
  'app/trip/[id].tsx',
  'app/trip/edit.tsx',
  'app/trip/new.tsx',
  'app/invite/[token].tsx',
  'src/components/DiscoveryCardMessage.tsx',
  'src/components/MeetupCardMessage.tsx',
  'src/components/MessageMediaBubble.tsx',
  'src/components/TelegraphInboxScreen.tsx',
  'src/components/TripAvailabilitySection.tsx',
  'src/components/TripInviteLinksSheet.tsx',
  'src/components/TripPage.tsx',
  'src/components/circle/CheckInActions.tsx',
  'src/components/circle/CircleMemberRow.tsx',
  'src/components/circle/MeetingPointCard.tsx',
  'src/components/circle/MyCircleMembersPanel.tsx',
  'src/components/itinerary/GeofenceSettingsSheet.tsx',
  'src/components/itinerary/HostAttendanceDashboard.tsx',
  'src/components/itinerary/PlanCheckInView.tsx',
  'src/components/trip/NeighborhoodMatchSheet.tsx',
  'src/features/memories/TripMemorySection.tsx',
  'src/features/telegraph/outbox/refusedCard.ts',
  'src/features/telegraph/requests/CancelRequestButton.tsx',
  'src/features/telegraph/savedMessages/SavedMessagesScreen.tsx',
  'src/features/telegraph/sharedContext/ConversationContext.tsx',
  'src/features/telegraph/sharing/tellNotSent.ts',
  'src/features/trips/planning/TripPlanSettingsSheet.tsx',
  'src/hooks/useGroupChat.ts',
  'src/components/ShareSheet.tsx',
  'src/components/DiscoveryShareSheet.tsx',
  'src/features/memories/social/MemoryShareSheet.tsx',
  'src/components/MeetupCreationSheet.tsx',
  'src/platform/input-assistance/social/confirmShareObject.ts',
];

function silentNotices(name: string, source: string): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'Alert.alert' && node.arguments.length < 3) {
      found.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.arguments[0]?.getText(file)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

it('the root of the app puts its dialog in the place of Alert.alert, and draws it outside every gate', () => {
  const layout = readFileSync(join(import.meta.dirname, '../../../app/_layout.tsx'), 'utf8');
  assert.match(layout, /^installWebAlert\(\);$/m);
  assert.match(layout, /export default function RootLayout\(\) \{\s*return \(\s*<><WebAlertHost \/><DeploymentGate /);
});

it('CONTROL: a notice is found, a question is not', () => {
  assert.equal(silentNotices('a.tsx', "Alert.alert('There was a problem', why);").length, 1);
  assert.deepEqual(silentNotices('a.tsx', "Alert.alert('Sure?', why, [{ text: 'Yes' }]); showAlert('There was a problem', why);"), []);
});

for (const name of FILES) {
  it(name, () => { assert.deepEqual(silentNotices(name, readFileSync(join(import.meta.dirname, '../../..', name), 'utf8')), []); });
}

it('no notice is titled only "Error": a title says "There was a problem" or what did not happen', () => {
  const base = join(import.meta.dirname, '../../..');
  const files = ['app', 'src'].flatMap((root) => readdirSync(join(base, root), { recursive: true, encoding: 'utf8' }).map((name) => join(root, name)))
    .filter((name) => /\.tsx?$/.test(name) && !/__tests__|\.test\./.test(name));
  assert.ok(files.length > 500, `only ${files.length} files were read`);
  const titled = /\b(?:Alert\.alert|showAlert|changeNotice)\([^\n]*?(['"])Error\1\s*,/;
  assert.ok(titled.test("Alert.alert('Error', 'x')") && titled.test("Alert.alert(...changeNotice(res, 'Error', 'x'))"));
  assert.deepEqual(files.filter((name) => titled.test(readFileSync(join(base, name), 'utf8'))), []);
});
