// Wrong on purpose: one screen is missing, one entry has no file, one is listed twice,
// one parent does not exist and one deep link opens nothing.
export const PORTAVA_LAYOUT_FILES = [{ key: 'ghost-layout', path: 'ghost/_layout' }];
export const PORTAVA_ROUTES = [
  { key: 'home', path: 'index', parent: null },
  { key: 'events', path: 'events/index', parent: null },
  { key: 'event', path: 'event/[id]', parent: 'evnts' },
  { key: 'trip', path: 'trip/[id]', parent: null, deepLink: '/journey/[id]' },
  { key: 'trip', path: 'trip/[id]', parent: null },
  { key: 'invite', path: 'invite', parent: null },
  { key: 'media', path: 'media/[album]/[item]', parent: null },
  { key: 'scanner', path: 'scanner', parent: null },
  { key: 'trips', path: '(tabs)/trips', parent: null },
  { key: 'gone', path: 'gone/index', parent: null },
];
