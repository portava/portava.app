/**
 * eventEditDiff — an event edit sends only what the host changed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields } from '../eventEditDiff.ts';

const initial = {
  title: 'Sunset walk',
  description: 'Bring water',
  startsAt: '2026-11-10T19:00:00',
  visibility: 'public',
  maxAttendees: 12,
  verifiedOnly: true,
  priceType: 'free',
  priceUrl: null,
  city: 'Cebu',
};

describe('changedFields', () => {
  it('sends nothing when nothing changed', () => {
    assert.deepEqual(changedFields({ ...initial }, initial), {});
  });

  it('sends only the changed field, so a description fix notifies nobody', () => {
    assert.deepEqual(changedFields({ ...initial, description: 'Bring water and a hat' }, initial), {
      description: 'Bring water and a hat',
    });
  });

  it('never sends visibility unless the host changed it', () => {
    const out = changedFields({ ...initial, title: 'Sunset walk II' }, initial);
    assert.equal('visibility' in out, false);
    assert.equal('state' in out, false);
  });

  it('clears an emptied optional detail and switches verified-only off', () => {
    assert.deepEqual(
      changedFields({ ...initial, description: undefined, maxAttendees: undefined, verifiedOnly: undefined }, initial),
      { description: null, maxAttendees: null, verifiedOnly: false },
    );
  });

  it('clears a removed cover and its preview metadata without changing the event', () => {
    const withCover = { ...initial, coverUrl: 'old.jpg', coverMediaType: 'image' };
    assert.deepEqual(changedFields({ ...initial, coverUrl: undefined, coverMediaType: undefined }, withCover), {
      coverUrl: null, coverMediaType: null, coverImageWidth: null, coverImageHeight: null,
    });
    assert.deepEqual(changedFields({ ...initial, title: 'Revised' }, withCover), { title: 'Revised' });
  });

  it('replaces dimensions with the new media even when the original summary omitted them', () => {
    const before = { ...initial, coverUrl: 'old.jpg', coverMediaType: 'image' };
    const video = { coverUrl: 'new.mp4', coverMediaType: 'video' };
    assert.deepEqual(changedFields(video, before), { ...video, coverImageWidth: null, coverImageHeight: null });
    const photo = { coverUrl: 'new.jpg', coverMediaType: 'image', coverImageWidth: 800, coverImageHeight: 420 };
    assert.deepEqual(changedFields(photo, before), photo);
    assert.deepEqual(changedFields(before, before), {});
  });

  it('leaves an emptied required field alone', () => {
    assert.deepEqual(changedFields({ ...initial, startsAt: undefined }, initial), {});
  });

  it('sends a ticket link removal (null) only when there was a link', () => {
    assert.deepEqual(changedFields({ ...initial }, { ...initial, priceType: 'external', priceUrl: 'https://t.example/x' }), {
      priceType: 'free',
      priceUrl: null,
    });
  });

  it('a removed cover clears its type and size too, even when the form never knew them', () => {
    const cover = { ...initial, coverUrl: 'https://cdn.example/a.jpg', coverMediaType: 'image' };
    assert.deepEqual(changedFields({ ...initial, coverUrl: undefined, coverMediaType: undefined }, cover), {
      coverUrl: null, coverMediaType: null, coverImageWidth: null, coverImageHeight: null,
    });
    assert.deepEqual(changedFields({ ...cover }, cover), {});
  });

  it('a replaced cover never keeps the old type or size', () => {
    const cover = { ...initial, coverUrl: 'https://cdn.example/a.jpg', coverMediaType: 'image' };
    assert.deepEqual(changedFields({ ...cover, coverUrl: 'https://cdn.example/b.jpg', coverImageWidth: 1600 }, cover), {
      coverUrl: 'https://cdn.example/b.jpg', coverMediaType: 'image', coverImageWidth: 1600, coverImageHeight: null,
    });
  });
});
