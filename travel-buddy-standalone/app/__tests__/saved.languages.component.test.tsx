/**
 * What kind of thing was saved, under its name: English writes every word of it with a capital ("Trip Request"), other
 * languages only the first.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';

jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — useFocusEffect runs the load once on mount, router is a stub.
jest.mock('expo-router', () => ({ useFocusEffect: (run: () => void) => { require('react').useEffect(run, [run]); }, router: { back: jest.fn(), push: jest.fn() } }));
const COLLECTION = { id: 'c-1', name: 'Hội An', coverUrl: null, position: 0, isDefault: false, itemCount: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
const mockItem = { id: 'i-1', entityType: 'trip_request', entityId: 'e-1', title: 'Đèn lồng', coverUrl: null, savedAt: '' };
const mockCollections = [COLLECTION];
jest.mock('../../src/services/collections', () => ({
  ...jest.requireActual('../../src/services/collections'),
  readCollections: async () => ({ ok: true, data: mockCollections }),
  getCollectionItems: async () => ({ ok: true, items: [mockItem], hasMore: false, nextCursor: null }),
}));
// NOTE: intentionally exhaustive — not opened here, header chrome, and a hook that needs Reanimated internals.
jest.mock('../../src/components/SavedPostsList', () => ({ SavedPostsList: () => null }));
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));

describe.each([['en', 'capitalize'], ['vi', 'none'], ['ar', 'none']] as const)('a saved thing in %s', (locale, capitals) => {
  const app = inLanguage(locale, () => ({
    SavedScreen: (require('../saved') as typeof import('../saved')).default,
    ...require('../../src/services/discoveryViewerScope.ts') as typeof import('../../src/services/discoveryViewerScope.ts'),
    ...require('../../src/services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../src/services/__tests__/observedOwnerSessionFixture.ts'),
    ...require('../../src/i18n/index.ts') as typeof import('../../src/i18n/index.ts'),
  }));

  it('has its kind in the capitals of the language', async () => {
    const { SavedScreen, codeText, setDiscoveryViewerFromSession, seedObservedOwnerSession, render, screen, fireEvent } = app();
    setDiscoveryViewerFromSession('owner'); seedObservedOwnerSession('owner', 'session');
    await render(<SavedScreen />);
    await fireEvent.press(await screen.findByText(COLLECTION.name));
    await screen.findByText(mockItem.title);
    const words = codeText(mockItem.entityType); // "trip request"
    const kind = screen.getByText(words.charAt(0).toUpperCase() + words.slice(1));
    expect((StyleSheet.flatten(kind.props.style) as { textTransform?: string }).textTransform).toBe(capitals);
  });
});
