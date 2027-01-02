const path = require('path'); const fs = require('fs');
const base = require('../../metro.config.js'); const root = path.resolve(__dirname, '../..');
base.watchFolders = [...(base.watchFolders ?? []), fs.realpathSync(root + '/node_modules'), fs.realpathSync(root + '/../node_modules')];
base.resolver.nodeModulesPaths = [fs.realpathSync(root + '/node_modules'), fs.realpathSync(root + '/../node_modules')];
const S = n => path.join(__dirname, 'stubs', n);
const MAP = [
  [/src\/services\/(blocks|mutes|restrict)\.ts$/, S('writes.ts')], [/src\/services\/reports\.ts$/, S('reports.ts')],
  [/src\/services\/follows\.ts$/, S('reads.ts')], [/src\/services\/(circleAgeSettings|availability|messaging)\.ts$/, S('reads.ts')],
  [/src\/context\/(SessionContext|BlockedIdsContext)\.tsx$/, S('context.tsx')],
  [/src\/hooks\/(useTripGuestList|useHighlightRingState|useNavBarCollapse|useBottomInset|useTripCrewMap|useUserInteractionContext|useRelationshipLabel|useNotificationScope)\.tsx?$/, S('hooks.ts')],
  [/src\/features\/trips\/shared\/useTripGuestList\.ts$/, S('hooks.ts')],
  [/src\/features\/trips\/crew\/(ArrivalBoard|CrewCallCard|TripNearbyCard|LiveShareSheet)\.tsx$/, S('nulls.tsx')],
  [/src\/components\/(circle\/MyCircleMembersPanel|HighlightRing|HighlightViewer|AvailabilityGrid|BestDaysBanner|MeetupCreationSheet)\.tsx$/, S('nulls.tsx')],
  [/src\/services\/rentABuddy\.ts$/, S('buddy.ts')], [/src\/components\/rentBuddy\/OfflineMeetingCard\.tsx$/, S('nulls.tsx')],
  [/src\/components\/SaveButton\.tsx$/, S('nulls.tsx')],
];
const prev = base.resolver.resolveRequest;
base.resolver.resolveRequest = (ctx, name, platform) => {
  if (name === 'expo-router') return { filePath: S('router.tsx'), type: 'sourceFile' };
  const r = prev(ctx, name, platform);
  if (r.filePath && !ctx.originModulePath.includes(path.join('.qa', 'menu-focus', 'stubs'))) for (const [re, to] of MAP) if (re.test(r.filePath)) return { filePath: to, type: 'sourceFile' };
  return r;
};
module.exports = base;
