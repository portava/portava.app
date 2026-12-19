import { logServiceError } from '../serviceErrorLog.ts';
import { serviceFailure, thrownFailure } from '../../services/serviceFailure.ts';

const mockCrumb = jest.fn();
jest.mock('../sentry.ts', () => ({
  ...jest.requireActual('../sentry.ts'),
  getSentry: () => ({ addBreadcrumb: mockCrumb }),
}));

const marker = 'PrivateMarker';
const warn = () => jest.spyOn(console, 'warn').mockImplementation(() => {});
beforeEach(() => { mockCrumb.mockReset(); });
afterEach(() => { jest.restoreAllMocks(); });

it('retains the operation, status and known code without invoking a payload serializer', () => {
  const write = warn();
  const serialize = jest.fn(() => marker);
  logServiceError('reports.request', { status: 403, statusText: 'Forbidden', raw: { toJSON: serialize } });
  serviceFailure('tripCrewLocation', { status: 409, statusText: 'Conflict' }, 'forbidden', 'Try again.');
  expect(serialize).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledTimes(2);
  expect(mockCrumb).toHaveBeenCalledTimes(2);
  const data = { operation: 'tripCrewLocation.request', status: 409, statusText: 'Conflict', raw: 'forbidden' };
  expect(JSON.parse(write.mock.calls[1]![1])).toMatchObject(data);
  expect(mockCrumb.mock.calls[1]![0].data).toMatchObject(data);
});

it('never logs a response sentence, reason phrase, custom error name or arbitrary operation', () => {
  const write = warn();
  const message = 'Cannot update ' + marker + '. Please try again.';
  expect(serviceFailure('tripCrewLocation', { status: 400, statusText: marker }, message, 'Try again.')).toBe(message);
  thrownFailure('blocks', Object.assign(new Error(message), { name: marker }));
  logServiceError(marker, { raw: [marker] });
  expect(write).toHaveBeenCalledTimes(3);
  expect(mockCrumb).toHaveBeenCalledTimes(3);
  for (const sink of [write, mockCrumb]) expect(JSON.stringify(sink.mock.calls)).not.toContain(marker);
});

it('keeps the original fallback when logging fails and never calls an exception stringifier', () => {
  warn().mockImplementation(() => { throw new Error('console unavailable'); });
  mockCrumb.mockImplementation(() => { throw new Error('reporter unavailable'); });
  const text = jest.fn(() => { throw new Error('no coercion'); });
  const raw = Object.assign(new Error(), { message: { toString: text } });
  expect(() => logServiceError('hashtag.threw', { raw })).not.toThrow();
  expect(text).not.toHaveBeenCalled();
  expect(serviceFailure('reports', { status: 500 }, null, 'Please retry.')).toBe('Please retry.');
  expect(mockCrumb).toHaveBeenCalledTimes(2);
});
