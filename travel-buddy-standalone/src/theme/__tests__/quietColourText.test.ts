/**
 * `color.faint` has a contrast of 2.3 to 2.9 on the light grounds of the app, so words, hints in a field and signs in it
 * cannot be read there: they take `color.mute`, or `color.muteStrong` on `color.haze`. Every place that keeps it is
 * named here with the reason. The palettes of Telegraph (`palette.faint`) follow the same rule.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { appSources } from '../../components/ui/__tests__/appTree.ts';
import { contrastOf } from '../readableOn.ts';
import { color } from '../tokens.ts';

/** On `color.ink` or another ground as dark. */
const DARK = {
  'src/components/MediaFilterEditor.tsx': 2, 'src/components/map/TimeMachineControl.tsx': 1, 'src/components/ui/VideoStoryTrimSheet.tsx': 1,
  'src/features/media/components/CityVisualPulse.tsx': 1, 'src/features/media/components/MediaContextSheet.tsx': 2,
  'src/features/media/components/MediaContributionSheet.tsx': 1, 'src/features/media/components/MediaTimeRail.tsx': 2,
  'src/features/media/components/MyWorldMemorySection.tsx': 2, 'src/features/media/components/PerspectiveMosaic.tsx': 1,
  'src/features/media/screens/MediaExperiencesScreen.tsx': 1, 'src/features/media/screens/MediaPerspectiveViewerScreen.tsx': 1,
  'src/features/media/screens/MediaPlacesScreen.tsx': 1, 'src/features/media/screens/MediaSearchScreen.tsx': 3,
  'src/features/media/screens/MyWorldMediaScreen.tsx': 1, 'src/components/layover/LayoverRoutedMapLayer.tsx': 1,
};
/** A control that cannot be used now, and is said to be disabled. */
const DISABLED = {
  'app/event/[id].tsx': 2, 'app/events/create/index.tsx': 1, 'app/explore-portava.tsx': 1, 'app/messages/[id].tsx': 1,
  'app/post/edit/[id].tsx': 1, 'app/profile/change-password.tsx': 1, 'src/components/GroupChatScreen.tsx': 1,
  'src/components/circle/CheckInActions.tsx': 2, 'src/components/search/SearchResultCard.tsx': 1,
  'src/components/selectors/GlobalCalendarPicker.tsx': 3, 'src/components/ui/MediaAttachmentTray.tsx': 1, 'src/components/ui/MediaPickerButton.tsx': 4,
};
/** A line, a dot, a border or an ornament: nothing to read. */
const DRAWN = {
  'app/(auth)/onboarding.tsx': 1, 'app/saved-places.tsx': 1, 'src/components/AvailabilityCard.tsx': 1, 'src/components/EventDiscoveryCard.tsx': 1,
  'src/components/PassportHero.tsx': 1, 'src/components/TripPage.tsx': 1, 'src/components/VerificationLevelsRail.tsx': 1,
  'src/components/discovery/DiscoveryCategoryTab.tsx': 2, 'src/components/intel/OptionPills.tsx': 1, 'src/components/itinerary/TimelineView.tsx': 1,
  'src/components/layover/LayoverRoutedMapPanel.tsx': 1, 'src/components/layover/layoverFormat.ts': 1,
  'src/components/loading/CompassLockLoader.tsx': 2, 'src/components/loading/PassportStampLoader.tsx': 1, 'src/features/trips/crew/ArrivalBoard.tsx': 1,
};

/** How often a file reads `.faint` of a palette, comments left out. */
function uses(file: string, code: string): number {
  if (!code.includes('.faint')) return 0;
  let n = 0;
  (function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'faint') n++;
    ts.forEachChild(node, visit);
  })(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return n;
}

test('the pale grey can be read on ink only, and its replacements on every light ground', () => {
  for (const ground of [color.paper, color.paperRaised, color.haze]) assert.ok(contrastOf(color.faint, ground)! < 3);
  assert.ok(contrastOf(color.faint, color.ink)! >= 4.5);
  for (const ground of [color.paper, color.paperRaised]) assert.ok(contrastOf(color.mute, ground)! >= 4.5);
  assert.ok(contrastOf(color.muteStrong, color.haze)! >= 4.5);
});
test('it is counted in code and not in a comment', () => {
  assert.equal(uses('x.tsx', "// color.faint\nconst s = { a: { color: color.faint }, b: on ? p.faint : 'x' }; <T placeholderTextColor={color.faint} />"), 3);
});
test('no words, hint or sign on a light ground are written in the pale grey', () => {
  const found = Object.fromEntries([...appSources()].filter(([file]) => !/^src\/theme\/|telegraphTheme\.ts$/.test(file)).map(([file, code]) => [file, uses(file, code)] as const).filter(([, n]) => n > 0));
  assert.deepEqual(found, { ...DARK, ...DISABLED, ...DRAWN }, 'take color.mute (color.muteStrong on color.haze); a place that may keep it is named above with its reason');
});
