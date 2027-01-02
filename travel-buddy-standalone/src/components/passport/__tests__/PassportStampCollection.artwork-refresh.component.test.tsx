/**
 * Artwork refresh — the collapsed owner's strip must recover when a stamp's
 * definition artwork changes in place after an earlier load failure.
 */
import React from 'react';
import { mapStamp, toLegacyStamp } from '../../../services/passportStampMappers.ts';
import { render, screen, act, fireEvent } from '@testing-library/react-native';
import { setPassportTelemetrySink, resetPassportTelemetrySink, type PassportTelemetryEvent } from '../../../features/passport/passportTelemetry.ts';
import { PassportStampCollection } from '../PassportStampCollection.tsx';
import type { PassportStamp } from '../../../types/models.ts';

const A = 'https://cdn.example.test/art/a.png';
const B = 'https://cdn.example.test/art/b.png';

function stamp(overrides: Partial<PassportStamp>): PassportStamp {
  return {
    id: 's1',
    kind: 'city',
    label: 'PORT EXAMPLE',
    earnedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  };
}

type Node = { type: string; props?: Record<string, any>; children?: Node[] | null };
function collect(n: Node | Node[] | null, out: Node[] = []): Node[] {
  if (!n) return out;
  if (Array.isArray(n)) { n.forEach((c) => collect(c, out)); return out; }
  if (n.type === 'Image') out.push(n);
  collect(n.children ?? null, out);
  return out;
}
const images = () => collect(screen.toJSON() as Node | Node[] | null) as Array<{ props: any }>;
const uris = () => images().map((i) => (i.props.source as { uri: string }).uri);
const fail = async (img: { props: { onError?: (e?: unknown) => void } }) =>
  act(async () => { img.props.onError?.({ nativeEvent: { error: "x" } }); });

const ui = (stamps: PassportStamp[]) => <PassportStampCollection stamps={stamps} isOwner />;

describe('PassportStampCollection — artwork changes in place', () => {
  it('recovers when corrected artwork replaces a failed one, and ignores A\'s late error', async () => {
    const view = await render(ui([stamp({ universalArtworkUrl: A })]));
    const imgA = images()[0];
    const lateA = imgA.props.onError;
    await fail(imgA);
    expect(images()).toHaveLength(0); // existing fallback

    await view.rerender(ui([stamp({ universalArtworkUrl: B })]));
    expect(uris()).toEqual([B]);

    await act(async () => { lateA({ nativeEvent: { error: 'late' } }); });
    expect(uris()).toEqual([B]);
    expect(screen.getByLabelText('PORT EXAMPLE stamp, Decorative')).toBeTruthy();
  });

  it('ignores a late error for old artwork when the stamp never failed before', async () => {
    const view = await render(ui([stamp({ universalArtworkUrl: A })]));
    const lateA = images()[0].props.onError;
    await view.rerender(ui([stamp({ universalArtworkUrl: B })]));
    await act(async () => { lateA({ nativeEvent: { error: 'late' } }); });
    expect(uris()).toEqual([B]);
  });

  it('does not retry an unchanged failed source across rerenders', async () => {
    const view = await render(ui([stamp({ universalArtworkUrl: A })]));
    await fail(images()[0]);
    await view.rerender(ui([stamp({ universalArtworkUrl: A, label: 'PORT EXAMPLE' })]));
    await view.rerender(ui([stamp({ universalArtworkUrl: A })]));
    expect(images()).toHaveLength(0);
  });

  it('handles A → B → A: stale A error is ignored, restored A can fail itself', async () => {
    const view = await render(ui([stamp({ universalArtworkUrl: A })]));
    const firstA = images()[0];
    const staleA = firstA.props.onError;
    await fail(firstA);
    await view.rerender(ui([stamp({ universalArtworkUrl: B })]));
    await view.rerender(ui([stamp({ universalArtworkUrl: A })]));
    expect(uris()).toEqual([A]);
    await act(async () => { staleA({ nativeEvent: { error: 'stale' } }); });
    expect(uris()).toEqual([A]);
    await fail(images()[0]);
    expect(images()).toHaveLength(0);
  });

  it('removes withdrawn artwork immediately and shows restored artwork', async () => {
    const view = await render(ui([stamp({ universalArtworkUrl: A })]));
    expect(uris()).toEqual([A]);
    await view.rerender(ui([stamp({ universalArtworkUrl: undefined })]));
    expect(images()).toHaveLength(0);
    await view.rerender(ui([stamp({ universalArtworkUrl: B })]));
    expect(uris()).toEqual([B]);
  });

  it('keeps failures independent between two stamps', async () => {
    const two = (a: string, b: string) => [
      stamp({ id: 's1', label: 'ONE', universalArtworkUrl: a }),
      stamp({ id: 's2', label: 'TWO', universalArtworkUrl: b }),
    ];
    const view = await render(ui(two(A, B)));
    await fail(images()[0]);
    expect(uris()).toEqual([B]);
    await view.rerender(ui(two(A, 'https://cdn.example.test/art/c.png')));
    expect(uris()).toEqual(['https://cdn.example.test/art/c.png']);
    await fail(images()[0]);
    expect(images()).toHaveLength(0);
    await view.rerender(ui(two(B, 'https://cdn.example.test/art/c.png')));
    expect(uris()).toEqual([B]);
  });

  it('keeps label, provenance and press action on the refreshed stamp', async () => {
    const onStampPress = jest.fn();
    const view = await render(
      <PassportStampCollection
        isOwner
        onStampPress={onStampPress}
        stamps={[stamp({ universalArtworkUrl: A, verification: 'verified' })]}
      />,
    );
    await fail(images()[0]);
    await view.rerender(
      <PassportStampCollection
        isOwner
        onStampPress={onStampPress}
        stamps={[stamp({ universalArtworkUrl: B, verification: 'verified' })]}
      />,
    );
    expect(screen.getByLabelText('PORT EXAMPLE stamp, Verified')).toBeTruthy();
    expect(screen.getByLabelText('Verified stamp')).toBeTruthy();
    expect(uris()).toEqual([B]);
    const events: PassportTelemetryEvent[] = [];
    setPassportTelemetrySink(event => events.push(event));
    try {
      await fireEvent.press(screen.getByLabelText('PORT EXAMPLE stamp, Verified'));
      expect(onStampPress).toHaveBeenCalledTimes(1);
      expect(onStampPress).toHaveBeenCalledWith(stamp({ universalArtworkUrl: B, verification: 'verified' }));
      expect(events).toEqual([{
        type: 'stamp_viewed',
        payload: { stampId: 's1', kind: 'city', verification: 'verified' },
      }]);
    } finally {
      resetPassportTelemetrySink();
    }
  });
});

const mapped = (fields: Record<string, unknown>) => toLegacyStamp(mapStamp({
  id: 's1', earned_at: '2026-01-02T00:00:00Z',
  definition: { name: 'Da Nang', universal_artwork_url: A },
  ...fields,
}));

it('uses a matching thumbnail, then the definition once, then the placeholder', async () => {
  const item = mapped({ activeArtworkUrl: A, thumbnailUrl: B });
  const view = await render(ui([item]));
  expect(uris()).toEqual([B]);
  const old = images()[0];
  await fail(old);
  expect(uris()).toEqual([A]);
  await fail(old);
  expect(uris()).toEqual([A]);
  await fail(images()[0]);
  expect(uris()).toEqual([]);
  await view.rerender(ui([mapped({ activeArtworkUrl: A, thumbnailUrl: B + '?new' })]));
  expect(uris()).toEqual([B + '?new']);
  await fail(old);
  expect(uris()).toEqual([B + '?new']);
});

it('keeps definition art when version, signature, or source pairing differs', async () => {
  const view = await render(ui([mapped({ activeArtworkUrl: B, thumbnailUrl: B + '?small' })]));
  expect(uris()).toEqual([A]);
  for (const fields of [
    { activeArtworkUrl: A + '?v=2', thumbnailUrl: B },
    { activeArtworkUrl: A, thumbnail_url: B },
    { activeArtworkUrl: A, thumbnailUrl: 'unsigned/path' },
    { thumbnailUrl: B },
  ]) {
    await view.rerender(ui([mapped(fields)]));
    expect(uris()).toEqual([A]);
  }
});

it('restores a thumbnail only when its exact full image returns, even after a stale error', async () => {
  const pair = (version: string) => mapped({
    activeArtworkUrl: A, thumbnailUrl: B,
    definition: { name: 'Da Nang', universal_artwork_url: version },
  });
  const view = await render(ui([pair(A)]));
  const first = images()[0];
  const sources = [uris()];
  for (const version of [A + '?revision=2', A + '?revision=3', A]) {
    await view.rerender(ui([pair(version)]));
    sources.push(uris());
  }
  await fail(first);
  expect(sources).toEqual([[B], [A + '?revision=2'], [A + '?revision=3'], [B]]);
  expect(uris()).toEqual([B]);
});
