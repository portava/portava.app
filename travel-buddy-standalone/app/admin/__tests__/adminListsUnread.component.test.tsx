/**
 * The admin lists of media, stamps, place images and visuals: a list that could not be read says so.
 *
 * Each of them kept its first, empty list after a failed read and drew "No reported items" or
 * "No visuals awaiting review". An admin then believes that nothing waits. The two overviews went
 * further: they drew zeros, and switches that looked off.
 *
 *   A1  every list: a failed read names the failure, offers a retry, and never says that it is empty
 *   A2  CONTROL: the same list says that it is empty once an empty answer was read
 *   A3  the numbers and switches of the two overviews are left out until they were read
 *   A4  a filter that could not be read does not leave the rows of the filter before on the screen
 *   A5  a refresh that failed keeps the rows that were read, and says so until one works
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import AdminMedia from '../media/index.tsx';
import AdminPlaceImages from '../place-images/index.tsx';
import AdminVisuals from '../visuals/index.tsx';
import FailedStampJobs from '../stamps/failed.tsx';
import StampDuplicates from '../stamps/duplicates.tsx';
import StampStudio from '../stamps/index.tsx';

type Answer = { ok: true; data: unknown } | { ok: false; status: number; error: string };
const mockAnswers = new Map<string, (arg: unknown) => Promise<Answer>>();
const mockCalls: string[] = [];
const mockRead = (name: string, arg?: unknown) => {
  mockCalls.push(name);
  return (mockAnswers.get(name) ?? (() => new Promise<Answer>(() => {})))(arg);
};

// NOTE: intentionally exhaustive; the real router leaks its global state between test files.
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn(), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; who may open an admin page has its own suites.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: jest.fn() }));
// NOTE: intentionally exhaustive; the image layer is not under test.
jest.mock('../../../src/components/CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../../../src/services/adminMedia', () => ({
  ...jest.requireActual('../../../src/services/adminMedia'),
  getMediaProcessingFailures: (a?: unknown) => mockRead('failures', a),
  getMediaReported: (a?: unknown) => mockRead('reported', a),
  getPostsInReview: (a?: unknown) => mockRead('inReview', a),
  getMediaWrongPlace: (a?: unknown) => mockRead('wrongPlace', a),
  getMediaGemsPending: (a?: unknown) => mockRead('gems', a),
  getMediaAiProvenance: (a?: unknown) => mockRead('aiLabels', a),
}));
jest.mock('../../../src/services/adminPlaceImages', () => ({
  ...jest.requireActual('../../../src/services/adminPlaceImages'),
  getPlaceImageQueue: (a?: unknown) => mockRead('imageQueue', a),
  getPlaceImageReports: (a?: unknown) => mockRead('imageReports', a),
}));
jest.mock('../../../src/services/adminVisuals', () => ({
  ...jest.requireActual('../../../src/services/adminVisuals'),
  getVisualStats: (a?: unknown) => mockRead('visualStats', a),
  getPendingReview: (a?: unknown) => mockRead('visualsPending', a),
  getVisualHistory: (a?: unknown) => mockRead('visualHistory', a),
}));
jest.mock('../../../src/services/adminStamps', () => ({
  ...jest.requireActual('../../../src/services/adminStamps'),
  getAdminStampQueue: (a?: unknown) => mockRead('stampJobs', a),
  getStampDuplicates: (a?: unknown) => mockRead('stampDuplicates', a),
  getAdminStampCatalog: (a?: unknown) => mockRead('stampCatalog', a),
  getStampWorkerHealth: (a?: unknown) => mockRead('stampWorker', a),
}));

const fails = (name: string) => mockAnswers.set(name, async () => ({ ok: false, status: 503, error: 'db_error' }));
const gives = (name: string, data: unknown) => mockAnswers.set(name, async () => ({ ok: true, data }));
const page = (items: unknown[]) => ({ items, pagination: { page: 1, limit: 50, total: items.length, hasMore: false } });
const visuals = (rows: unknown[]) => ({ visuals: rows, total: rows.length, page: 1 });
const open = async (tab: string | null) => { if (tab) await fireEvent.press(await screen.findByText(tab)); };

beforeEach(() => { mockAnswers.clear(); mockCalls.length = 0; });

describe.each([
  ['media: processing', AdminMedia, null, 'failures', 'The processing failures could not be loaded.', 'No processing failures', page([])],
  ['media: under review', AdminMedia, 'Under review', 'inReview', 'The posts under review could not be loaded.', 'No posts under review', page([])],
  ['media: reported', AdminMedia, 'Reported', 'reported', 'The reported items could not be loaded.', 'No reported items', page([])],
  ['media: wrong place', AdminMedia, 'Wrong place', 'wrongPlace', 'The wrong-place reports could not be loaded.', 'No wrong-place reports', page([])],
  ['media: gems', AdminMedia, 'Gems', 'gems', 'The pending Gems submissions could not be loaded.', 'No pending Gems submissions', page([])],
  ['media: AI labels', AdminMedia, 'AI labels', 'aiLabels', 'The AI-provenance items could not be loaded.', 'No AI-provenance flagged items', page([])],
  ['place images: queue', AdminPlaceImages, null, 'imageQueue', 'The image queue could not be loaded.', 'No images pending review', page([])],
  ['place images: reports', AdminPlaceImages, 'Reports', 'imageReports', 'The image reports could not be loaded.', 'No unresolved reports', page([])],
  ['visuals: pending', AdminVisuals, 'Pending review', 'visualsPending', 'The visuals awaiting review could not be loaded.', 'No visuals awaiting review', visuals([])],
  ['visuals: history', AdminVisuals, 'History', 'visualHistory', 'The history could not be loaded.', 'No results', visuals([])],
  ['stamps: failed jobs', FailedStampJobs, null, 'stampJobs', 'The failed jobs could not be loaded.', 'No failed generation jobs', { jobs: [], total: 0, page: 1 }],
  ['stamps: duplicates', StampDuplicates, null, 'stampDuplicates', 'The duplicate entries could not be loaded.', 'No duplicate pairs detected', { duplicates: [] }],
])('%s', (_name, Screen, tab, read, failedWords, emptyWords, empty) => {
  it('A1 a failed read is named, a retry reads again', async () => {
    fails(read);
    await render(<Screen />);
    await open(tab);
    await screen.findByText(failedWords);
    expect(screen.queryByText(emptyWords)).toBeNull();

    gives(read, empty);
    const before = mockCalls.filter((c) => c === read).length;
    await fireEvent.press(screen.getByLabelText('Retry'));
    await screen.findByText(emptyWords);
    expect(screen.queryByText(failedWords)).toBeNull();
    expect(mockCalls.filter((c) => c === read).length).toBe(before + 1);
  });

  it('A2 CONTROL: an empty answer says that it is empty', async () => {
    gives(read, empty);
    await render(<Screen />);
    await open(tab);
    await screen.findByText(emptyWords);
    expect(screen.queryByText(failedWords)).toBeNull();
    expect(screen.queryByLabelText('Retry')).toBeNull();
  });
});

const STATS = {
  generationsToday: 4, generationsWeek: 9, byType: {}, byStatus: { success: 9, failed: 0, blocked: 0, reused: 0, queued: 0, generating: 0 },
  avgAttemptsPerSuccess: 1, estimatedCostThisMonth: 1, billableCount: 9, costPerImage: 0.1, providerStatus: 'healthy',
  providerEnabled: true, eventHeadersEnabled: true, placeHeadersEnabled: true, queueDepth: 0, avgGenerationDurationMs: null, topStyles: [], regenerationRate: 0,
};
const CATALOG = { entries: [], total: 0, page: 1, statusCounts: { pending_artwork: 2, review_required: 7, approved: 31, rejected: 0, retryable_failed: 5 } };

describe('the two overviews', () => {
  it('A3 visuals: no switch is drawn until their state was read', async () => {
    fails('visualStats');
    await render(<AdminVisuals />);
    await screen.findByText('The overview could not be loaded, so the switches cannot be shown.');
    expect(screen.queryAllByRole('switch')).toHaveLength(0);

    gives('visualStats', STATS);
    await fireEvent.press(screen.getByLabelText('Retry'));
    await waitFor(() => expect(screen.queryAllByRole('switch').length).toBeGreaterThan(0));
    expect(screen.getAllByRole('switch').every((s) => s.props.value === true)).toBe(true);
  });

  it('A3 stamps: no zero is drawn until the catalog was read', async () => {
    fails('stampCatalog');
    fails('stampWorker');
    await render(<StampStudio />);
    await screen.findByText('The catalog could not be loaded, so its numbers are missing.');
    expect(screen.queryByText('0')).toBeNull();
    expect(screen.getAllByText('?').length).toBeGreaterThan(3);
    expect(screen.getByText('Review pending artwork')).toBeTruthy();
    expect(screen.getByText('Failed generation jobs')).toBeTruthy();

    gives('stampCatalog', CATALOG);
    await fireEvent.press(screen.getByLabelText(/retry|try again/i));
    await screen.findByText('31');
    expect(screen.getByText('Review pending artwork (7)')).toBeTruthy();
    expect(screen.getByText('Failed generation jobs (5)')).toBeTruthy();
    expect(screen.queryByText('The catalog could not be loaded, so its numbers are missing.')).toBeNull();
  });
});

const IMAGE = {
  id: 'v-1', entity_id: 'p-1', entity_type: 'place', name: 'Dragon Bridge', city: 'Da Nang', country: 'Vietnam', category: 'landmark',
  accuracy_status: 'unverified', image_source_type: 'google', image_url: null, thumbnail_url: null, needsReview: false,
  reportCount: 0, openReportCount: 0, created_at: '2026-12-01T00:00:00.000Z',
};
const pull = async () => {
  const [list] = screen.container.queryAll((el) => typeof el.props.refreshControl?.props?.onRefresh === 'function');
  await act(async () => { list.props.refreshControl.props.onRefresh(); });
};

const AT = '2026-12-01T00:00:00.000Z';
const STAMP = { id: 'a', display_name: 'Bridge A', stamp_type: 'city', country_code: 'VN', status: 'approved', artwork_url: null, created_at: AT };
const STALE = 'The last request failed. These rows were read before it.';

describe.each([
  ['media: processing', AdminMedia, null, 'failures', 'post-77', page([{ id: 'f1', post_id: 'post-77', media_type: 'image', processing_status: 'failed', created_at: AT }])],
  ['media: under review', AdminMedia, 'Under review', 'inReview', 'paper lantern', page([{ id: 'p1', content: 'paper lantern', heldBy: 'server', reason: null, primaryMedia: null, created_at: AT }])],
  ['media: reported', AdminMedia, 'Reported', 'reported', 'Spam', page([{ id: 'r1', reason_code: 'spam', status: 'open', created_at: AT }])],
  ['media: wrong place', AdminMedia, 'Wrong place', 'wrongPlace', 'gem-77', page([{ id: 'w1', target_id: 'gem-77', reason_code: 'wrong', status: 'open', created_at: AT }])],
  ['media: gems', AdminMedia, 'Gems', 'gems', 'Quiet Pier', page([{ id: 'g1', name: 'Quiet Pier', city: 'Da Nang', category: 'view', status: 'pending', created_at: AT }])],
  ['media: AI labels', AdminMedia, 'AI labels', 'aiLabels', /Event · event-77/, page([{ id: 'l1', entity_type: 'event', entity_id: 'event-77', created_at: AT }])],
  ['place images: queue', AdminPlaceImages, null, 'imageQueue', 'p-1', page([IMAGE])],
  ['place images: reports', AdminPlaceImages, 'Reports', 'imageReports', 'place-77', page([{ id: 'p1', place_id: 'place-77', report_reason: 'wrong photo', created_at: AT }])],
  ['visuals: pending', AdminVisuals, 'Pending review', 'visualsPending', 'Marble Hill', visuals([{ id: 'v1', placeName: 'Marble Hill', entity_id: 'e1', created_at: AT }])],
  ['stamps: failed jobs', FailedStampJobs, null, 'stampJobs', 'catalog-77', { jobs: [{ id: 'j1', catalog_id: 'catalog-77', status: 'retryable_failed', attempts: 1, max_attempts: 3, updated_at: AT }], total: 1, page: 1 }],
  ['stamps: duplicates', StampDuplicates, null, 'stampDuplicates', 'Bridge A', { duplicates: [{ reason: 'same_name', a: STAMP, b: { ...STAMP, id: 'b', display_name: 'Bridge B' } }] }],
])('%s', (_name, Screen, tab, read, row, filled) => {
  it('A5 rows stay after a failed refresh, with a word about it and a retry', async () => {
    gives(read, filled);
    await render(<Screen />);
    await open(tab);
    await screen.findByText(row);
    expect(screen.queryByText(STALE)).toBeNull();

    fails(read);
    await pull();
    await screen.findByText(STALE);
    expect(screen.getByText(row)).toBeTruthy();

    gives(read, filled);
    await fireEvent.press(screen.getByLabelText('Try again'));
    await waitFor(() => expect(screen.queryByText(STALE)).toBeNull());
    expect(screen.getByText(row)).toBeTruthy();
  });
});

describe('rows that were already read', () => {
  it('A4 a filter that could not be read does not show the rows of the filter before', async () => {
    mockAnswers.set('imageQueue', async (filters) => ((filters as { has_reports?: boolean }).has_reports
      ? { ok: false, status: 503, error: 'db_error' } : { ok: true, data: page([IMAGE]) }));
    await render(<AdminPlaceImages />);
    await screen.findByText('Review queue (1)');
    await fireEvent.press(screen.getByText('Has reports'));
    await screen.findByText('The image queue could not be loaded.');
    expect(screen.queryByText('Review queue (1)')).toBeNull();
    expect(screen.queryByText('No images pending review')).toBeNull();
  });

  it('A5 a refresh that failed keeps the rows', async () => {
    gives('imageQueue', page([IMAGE]));
    await render(<AdminPlaceImages />);
    await screen.findByText('Review queue (1)');
    fails('imageQueue');
    await pull();
    await waitFor(() => expect(mockCalls.filter((c) => c === 'imageQueue')).toHaveLength(2));
    expect(screen.getByText('Review queue (1)')).toBeTruthy();
    expect(screen.queryByText('The image queue could not be loaded.')).toBeNull();
  });
});
