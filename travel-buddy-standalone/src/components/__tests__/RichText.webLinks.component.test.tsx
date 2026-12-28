import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { ...jest.requireActual('expo-router').router, push: jest.fn() },
}));

// NOTE: intentional stubs — this exercises text taps, not network-backed tag previews.
jest.mock('../TagPreviewSheet.tsx', () => ({ TagPreviewSheet: () => null }));
jest.mock('../../services/tagging.ts', () => ({ removeSelfTag: jest.fn() }));
jest.mock('../../lib/navigateToProfile.ts', () => ({ navigateToProfile: jest.fn() }));

import { navigateToProfile } from '../../lib/navigateToProfile.ts';
import { RichText } from '../RichText.tsx';

afterEach(() => jest.clearAllMocks());

it('keeps ordinary consumers and non-web schemes as plain text', async () => {
  const text = 'https://example.com javascript:alert(1) tel:112';
  const view = await render(<RichText content={text} />);
  expect(view.getByText(text)).toBeTruthy();
  expect(view.queryAllByRole('link')).toHaveLength(0);
});

it('makes plain chat URLs tappable without fetching previews or activating other schemes', async () => {
  const open = jest.fn();
  const view = await render(<RichText
    content="See https://example.com/guide. tel:112 javascript:alert(1)"
    onWebLinkPress={open}
  />);
  expect(open).not.toHaveBeenCalled();
  expect(view.getAllByRole('link')).toHaveLength(1);
  await fireEvent.press(view.getByRole('link', { name: 'https://example.com/guide' }));
  expect(open).toHaveBeenCalledWith('https://example.com/guide');
  expect(view.getByText('. tel:112 javascript:alert(1)')).toBeTruthy();
});

it('opens an opted-in web URL without punctuation while preserving mention and hashtag actions', async () => {
  const open = jest.fn();
  const content = '@alice see (https://example.com/guide#stay), then #travel. tel:112';
  const hashtagStart = content.indexOf('#travel');
  const view = await render(<RichText
    content={content}
    onWebLinkPress={open}
    tags={[{ type: 'user', id: 'alice-id', matchToken: 'alice', startChar: 0, endChar: 6 }]}
    hashtagUsages={[{ slug: 'travel', startChar: hashtagStart, endChar: hashtagStart + 7 }]}
  />);
  expect(open).not.toHaveBeenCalled();
  expect(view.getAllByRole('link')).toHaveLength(3);
  await fireEvent.press(view.getByRole('link', { name: 'https://example.com/guide#stay' }));
  expect(open).toHaveBeenCalledWith('https://example.com/guide#stay');
  await fireEvent.press(view.getByRole('link', { name: '@alice' }));
  expect(navigateToProfile).toHaveBeenCalledWith('alice', 'alice-id', undefined);
  await fireEvent.press(view.getByRole('link', { name: '#travel' }));
  expect(router.push).toHaveBeenCalledWith('/hashtag/travel');
  expect(view.getByText(/\), then/)).toBeTruthy();
  expect(view.getByText('. tel:112')).toBeTruthy();
});

it('honors disabled navigation even when a web callback is supplied', async () => {
  const open = jest.fn();
  const view = await render(<RichText content="https://example.com" onWebLinkPress={open} disableNavigation />);
  expect(view.queryAllByRole('link')).toHaveLength(0);
  expect(open).not.toHaveBeenCalled();
});
