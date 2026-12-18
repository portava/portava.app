export const PORTAVA_LAYOUT_FILES = [{ key: 'root', path: '_layout' }, { key: 'tabs-layout', path: '(tabs)/_layout' }];
export const PORTAVA_ROUTES = [
  { key: 'entry', path: 'index', parent: null, deepLink: '/' },
  { key: 'home', path: '(tabs)/index', parent: null },
  { key: 'trips', path: '(tabs)/trips', parent: 'home', deepLink: '/trips' },
  { key: 'events', path: 'events/index', parent: 'home' },
  { key: 'event-new', path: 'event/new', parent: 'events' },
  { key: 'event', path: 'event/[id]', parent: 'events', deepLink: '/event/[id]' },
  { key: 'docs', path: 'docs/[...path]', parent: null },
  { key: 'settings', path: 'settings/index', parent: null },
  { key: 'privacy', path: 'settings/privacy', parent: 'settings' },
  { key: 'camera', path: 'camera', parent: null },
  { key: 'scanner', path: 'scanner', parent: null },
  { key: 'buddy', path: '(rent-a-buddy)/buddy/[id]', parent: null },
  { key: 'not-found', path: '+not-found', parent: null },
];
