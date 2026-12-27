/**
 * EventComposerSheet with the real GeneratedHeaderPicker and its hook — the form and the event agree about the cover.
 *
 * The server puts a generated picture on an event by itself only while it has no cover; over a cover it waits for
 * Accept. The form did not know: it sent its earlier upload over an accepted picture, kept a removed one, showed a
 * picture as the header that was not on the event, and said nothing when Accept failed. The stand-in server below
 * keeps the event's cover by the server's rules, so each test ends with what guests would see.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type * as ImagePickerNS from 'expo-image-picker';
import { EventComposerSheet } from '../EventComposerSheet.tsx';
import { createEvent, updateEvent, type EventSummary } from '../../services/events.ts';
import { uploadMedia } from '../../services/media.ts';

// NOTE: intentionally exhaustive — expo-image-picker requires native modules unavailable in jest-expo.
jest.mock('expo-image-picker', () => ({ MediaTypeOptions: { Images: 'Images', Videos: 'Videos', All: 'All' } }));
// NOTE: intentionally exhaustive — uploadMedia calls the API server and Supabase auth stack.
jest.mock('../../services/media.ts', () => ({ uploadMedia: jest.fn() }));
// NOTE: intentionally exhaustive — createEvent/updateEvent hit the API server.
jest.mock('../../services/events.ts', () => ({ createEvent: jest.fn(), updateEvent: jest.fn() }));
// NOTE: intentionally exhaustive — useFeatureFlags imports the Supabase client and async-storage.
jest.mock('../../context/FeatureFlagsContext.tsx', () => ({
  useFeatureFlags: () => ({ isEnabled: (flag: string) => flag !== 'ai_event_auto_suggest_enabled' }),
}));
// NOTE: intentionally exhaustive — token minting is not under test.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: jest.fn(async () => 'tok') }));
// NOTE: intentionally exhaustive — the channel opens a Supabase socket; the poll is what reports here.
jest.mock('../../hooks/useVisualStatusChannel.ts', () => ({ useVisualStatusChannel: () => undefined }));

let mockOnResult: ((asset: ImagePickerNS.ImagePickerAsset) => void) | null = null;
// NOTE: intentionally exhaustive — MediaSourceSheet launches a native picker; the stand-in hands assets over directly.
jest.mock('../ui/MediaSourceSheet.tsx', () => ({
  MediaSourceSheet: (props: { onResult: (asset: ImagePickerNS.ImagePickerAsset) => void }) => {
    mockOnResult = props.onResult;
    return null;
  },
}));
// NOTE: intentionally exhaustive — the style sheet is native modal code; a style is not chosen here.
jest.mock('../visuals/StylePickerSheet.tsx', () => ({ StylePickerSheet: () => null }));
// NOTE: intentionally exhaustive — picker components import native modal/gesture modules unavailable in jest-expo.
jest.mock('../selectors/GlobalCalendarPicker.tsx', () => ({ GlobalCalendarPicker: () => null }));
// NOTE: intentionally exhaustive — picker components import native modal/gesture modules unavailable in jest-expo.
jest.mock('../selectors/GlobalTimePicker.tsx', () => ({ GlobalTimePicker: () => null }));
// NOTE: intentionally exhaustive — GlobalPlacePicker imports MapLibre native modules unavailable in jest-expo.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentionally exhaustive — VideoThumbnail imports expo-image, a native module unavailable in jest-expo.
jest.mock('../ui/VideoThumbnail.tsx', () => ({ VideoThumbnail: () => null }));
// NOTE: intentionally exhaustive — KeyboardAvoidingView's native keyboard metrics crash jest-expo.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: React.PropsWithChildren) => {
    const { View } = jest.requireActual<typeof import('react-native')>('react-native');
    return <View>{children}</View>;
  },
}));

const UPLOAD = 'https://cdn.test/upload.jpg';
const PHOTO = { uri: 'file:///new.jpg', type: 'image', mimeType: 'image/jpeg' } as ImagePickerNS.ImagePickerAsset;
const picture = (id: string) => `https://cdn.test/${id}.webp`;
const PROPOSAL = /not the header yet/;
const REFUSAL = 'The image could not be applied right now. Please try again.';

/** The event as the server has it. */
let cover: string | null = null;
let visuals: { id: string; status: string; source_image_url: string }[] = [];
let refuseAccept = false;
let refuseRemove = false;
const row = (v: (typeof visuals)[number]) => ({ ...v, purpose: 'event_header', style: 'portava_editorial', is_cover: cover === v.source_image_url });
const reply = (status: number, body: object) => ({ ok: status < 400, status, json: async () => body });

async function server(url: string, init: { method?: string } = {}) {
  const id = /\/api\/visuals\/([^/]+)/.exec(url)?.[1];
  const v = visuals.find((x) => x.id === id);
  if (id === 'entity') return reply(200, { visuals: [...visuals].reverse().map(row) });
  if (id === 'generate') {
    const made = { id: `vis-${visuals.length + 1}`, status: 'ready', source_image_url: picture(`vis-${visuals.length + 1}`) };
    visuals.push(made);
    cover ??= made.source_image_url; // a generation fills an empty cover, and nothing else
    return reply(202, { id: made.id, status: 'queued' });
  }
  if (!v) return reply(404, { error: 'not_found' });
  if (url.endsWith('/accept')) {
    if (refuseAccept) return reply(503, { error: 'degraded_unavailable', message: REFUSAL });
    cover = v.source_image_url;
    return reply(200, { ok: true });
  }
  if (init.method === 'DELETE') {
    if (refuseRemove) return reply(503, { error: 'degraded_unavailable', message: REFUSAL });
    v.status = 'replaced';
    if (cover === v.source_image_url) cover = null;
    return reply(200, { ok: true });
  }
  return reply(200, { visual: row(v) });
}

const event = (over = {}) => ({
  id: 'ev-1', title: 'Rooftop drinks', state: 'open', visibility: 'public', startsAt: '2030-06-07T20:00:00.000Z',
  chatEnabled: true, waitlistEnabled: true, priceType: 'free', coverUrl: null, coverMediaType: null, ...over,
}) as unknown as EventSummary;
const mockUpdate = updateEvent as jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  cover = null; visuals = []; refuseAccept = false; refuseRemove = false; mockOnResult = null;
  (global as unknown as { fetch: unknown }).fetch = jest.fn(server);
  (uploadMedia as jest.Mock).mockReset().mockResolvedValue({ ok: true, url: UPLOAD, processed: true });
  (createEvent as jest.Mock).mockReset().mockImplementation(async () => ({ ok: true, data: event() }));
  mockUpdate.mockReset().mockImplementation(async (_id: string, input: { coverUrl?: string | null }) => {
    if (input.coverUrl !== undefined) cover = input.coverUrl;
    return { ok: true, data: event({ coverUrl: cover, coverMediaType: cover ? 'image' : null }) };
  });
});
afterEach(() => { jest.useRealTimers(); });

const button = (name: string) => screen.getByRole('button', { name });
async function press(name: string) {
  await fireEvent.press(button(name));
  await act(async () => {});
}
/** Generates a picture and waits until the poll has reported it. */
async function generate() {
  await press(screen.queryByRole('button', { name: 'Generate AI header' }) ? 'Generate AI header' : 'Regenerate AI header');
  await act(async () => {});
  await act(async () => { jest.advanceTimersByTime(5100); });
  await act(async () => {});
}
async function open(initialEvent?: EventSummary) {
  cover = initialEvent?.coverUrl ?? null;
  await render(<EventComposerSheet onDismiss={jest.fn()} onCreated={jest.fn()} onUpdated={jest.fn()} initialEvent={initialEvent} />);
  await act(async () => {});
  if (!initialEvent) await fireEvent.changeText(screen.getByPlaceholderText('e.g. Sunset hike at Mount Batang'), 'Picnic');
}
const upload = () => act(async () => { mockOnResult!(PHOTO); });
async function save(label: RegExp) {
  for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(screen.getByText(label));
  await act(async () => {});
}
const publish = () => save(/^Publish/);

describe('a new event', () => {
  it('keeps the accepted picture on save, not the earlier upload', async () => {
    await open();
    await upload();
    await generate();
    await press('Accept AI header');
    expect(cover).toBe(picture('vis-1'));
    await publish();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(cover).toBe(picture('vis-1'));
  });

  it('an upload that is still on its way does not replace the picture accepted after it', async () => {
    let finish: (value: unknown) => void = () => undefined;
    (uploadMedia as jest.Mock).mockImplementation(() => new Promise((done) => { finish = done; }));
    await open();
    await generate();
    await generate();
    await upload();
    await press('Accept AI header');
    await act(async () => { finish({ ok: true, url: UPLOAD, processed: true }); });
    await publish();
    expect(cover).toBe(picture('vis-2'));
  });

  it('keeps an upload made after Accept', async () => {
    await open();
    await generate();
    await press('Accept AI header');
    await upload();
    await publish();
    expect(cover).toBe(UPLOAD);
  });

  it('is published without the picture that was removed', async () => {
    await open();
    await generate();
    expect(cover).toBe(picture('vis-1'));
    await press('Remove AI header');
    expect(screen.queryByRole('button', { name: 'Remove cover image' })).toBeNull();
    await publish();
    expect(cover).toBeNull();
  });

  it.each([
    ['is about another event', false, { id: 'ev-2' }, 'Could not confirm the event update. Refresh the event or try again.'],
    ['still shows the removed cover', true, { coverUrl: picture('vis-1'), coverMediaType: 'image' }, 'Could not confirm removal of the cover. Refresh the event or try again.'],
  ])('is not taken as created on an answer that %s', async (_what, removeCover, answer, message) => {
    const onCreated = jest.fn();
    await render(<EventComposerSheet onDismiss={jest.fn()} onCreated={onCreated} />);
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. Sunset hike at Mount Batang'), 'Picnic');
    await generate();
    if (removeCover) await press('Remove cover image');
    mockUpdate.mockResolvedValueOnce({ ok: true, data: event(answer) });
    await publish();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByText(message)).toBeTruthy();
    await fireEvent.press(screen.getByText(/^Publish/));
    await act(async () => {});
    expect(mockUpdate.mock.calls.map(([id]) => id)).toEqual(['ev-1', 'ev-1']);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('does not get a removed picture back from an answer that was already on its way', async () => {
    await open();
    await generate();
    await press('Regenerate AI header');
    await act(async () => { jest.advanceTimersByTime(2600); });
    await act(async () => {});
    expect(screen.getByText(PROPOSAL)).toBeTruthy(); // the server is asked about it once more
    const late: { arrive?: () => void } = {};
    const answer = await server('/api/visuals/vis-2');
    (global.fetch as jest.Mock).mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'DELETE' ? server(url, init) : new Promise((done) => { late.arrive = () => done(answer); }));
    await act(async () => { jest.advanceTimersByTime(2500); });
    await act(async () => {});
    expect(late.arrive).toBeDefined();
    await press('Remove AI header');
    await act(async () => { late.arrive!(); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => {});
    expect(screen.queryByText(PROPOSAL)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept AI header' })).toBeNull();
  });

  it('is published without a generated cover that was taken off in the cover field', async () => {
    await open();
    await generate();
    await press('Remove cover image');
    await publish();
    expect(cover).toBeNull();
  });

  it('shows the first picture as its cover, and a second one only as a proposal', async () => {
    await open();
    await generate();
    expect(button('Remove cover image')).toBeTruthy();
    expect(screen.queryByText(PROPOSAL)).toBeNull();
    await generate();
    expect(screen.getByText(PROPOSAL)).toBeTruthy();
    expect(cover).toBe(picture('vis-1'));
    await press('Accept AI header');
    expect(screen.queryByText(PROPOSAL)).toBeNull();
    await publish();
    expect(cover).toBe(picture('vis-2'));
  });

  it('that is published without Accept keeps the cover that the form showed', async () => {
    await open();
    await generate();
    await generate();
    await publish();
    expect(cover).toBe(picture('vis-1'));
  });
});

describe('a picture that could not be applied or removed', () => {
  it('is said beside Accept, and the message goes away once it works', async () => {
    await open();
    await generate();
    await generate();
    refuseAccept = true;
    await press('Accept AI header');
    expect(screen.getByText(REFUSAL)).toBeTruthy();
    expect(screen.getByText(PROPOSAL)).toBeTruthy();
    refuseAccept = false;
    await press('Accept AI header');
    expect(screen.queryByText(REFUSAL)).toBeNull();
    expect(cover).toBe(picture('vis-2'));
  });

  it('a failed removal is said too, and the cover stays in the form', async () => {
    await open();
    await generate();
    refuseRemove = true;
    await press('Remove AI header');
    expect(screen.getByText(REFUSAL)).toBeTruthy();
    expect(button('Remove cover image')).toBeTruthy();
  });
});

describe('an event that has a cover', () => {
  const OLD = 'https://cdn.test/old.jpg';

  it('offers the picture as a proposal, and a save after Accept leaves it alone', async () => {
    await open(event({ coverUrl: OLD, coverMediaType: 'image' }));
    await generate();
    expect(screen.getByText(PROPOSAL)).toBeTruthy();
    expect(cover).toBe(OLD);
    await press('Accept AI header');
    await save(/^Save changes/);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(cover).toBe(picture('vis-1'));
  });

  it('can still lose the accepted picture through the cover field', async () => {
    await open(event({ coverUrl: OLD, coverMediaType: 'image' }));
    await generate();
    await press('Accept AI header');
    await press('Remove cover image');
    await fireEvent.press(screen.getByText('Next'));
    await fireEvent.press(screen.getByText('Back')); // the picker is mounted again, and must not bring it back
    await act(async () => {});
    await save(/^Save changes/);
    expect(cover).toBeNull();
  });
});
