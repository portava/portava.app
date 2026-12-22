/**
 * Trip Detail open and pull-to-refresh, split by part. An ordinary run takes two
 * samples and checks only behaviour: time is recorded, never asserted. The
 * matched runs come from run-timing.mjs; see README.md.
 */
import { cleanup, screen } from '@testing-library/react-native';
import { beginSample, compiledFunctions, endSample, eventStep, guardNetwork, mountStep, sampleIndexes, sinceStart } from './timingProbe.tsx';
import { fetchTripReadiness, loadTripDetail, reloadTrip } from './tripDetailFixture.tsx';

const TripDetail = loadTripDetail();
let network: ReturnType<typeof guardNetwork>;

beforeEach(() => { network = guardNetwork(); reloadTrip.mockReset().mockResolvedValue(undefined); });
afterEach(async () => { await cleanup(); network.restore(); });

/** Resolves on the next microtask, as the earlier runs' mock did, and notes both ends. */
function readinessReplies() {
  const reads: { refresh: boolean; issuedMs: number; repliedMs?: number }[] = [];
  fetchTripReadiness.mockReset().mockImplementation(async (_id: string, refresh: boolean) => {
    const read: (typeof reads)[number] = { refresh, issuedMs: sinceStart() };
    reads.push(read);
    await null;
    read.repliedMs = sinceStart();
    return { state: 'off' };
  });
  return reads;
}

it.each(sampleIndexes())('opens and refreshes with one readiness read each (sample %i)', async sample => {
  const reads = readinessReplies();
  beginSample();
  await mountStep('open', <TripDetail />);
  const openMs = sinceStart();
  expect(reads.map(read => read.refresh)).toEqual([false]);

  const { onRefresh } = screen.getByTestId('trip-detail-scroll').props.refreshControl.props;
  await eventStep('pull', onRefresh);
  const record = endSample({ journey: 'trips', sample, openMs, reads, networkAttempts: network.attempts.length });

  expect(reads.map(read => read.refresh)).toEqual([false, true]);
  expect(reloadTrip).toHaveBeenCalledTimes(1);
  expect(network.attempts).toEqual([]);
  expect(record.steps.map(step => step.name)).toEqual(['open', 'pull']);
  expect(record.steps[0]!.renderMs).toBeGreaterThan(0);
});

// Ordinary Jest uses Expo's test preset without the React Compiler.
const mode = process.env.TRIP_TIMING_COMPILER ?? 'off';
it('runs in the expected compiler mode', async () => {
  expect(['off', 'on', 'skip']).toContain(mode);
  readinessReplies();
  const compiled = await compiledFunctions(() => mountStep('open', <TripDetail />));
  expect(compiled.has('TripDetailScreen')).toBe(mode === 'on');
  expect(compiled.size > 0).toBe(mode !== 'off');
});
