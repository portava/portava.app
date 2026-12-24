/**
 * The route screen in Vietnamese and Arabic, over a route that a made-up server holds: nothing of it is left in English,
 * a stop is marked with the server's own word, and what goes to Compass carries none of the invisible marks that keep a
 * Latin name in place inside Arabic text.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

const mockAsk = jest.fn(async (_question: string) => ({ ok: true, data: { quickActions: [] } }));
jest.mock('../../../src/services/compass', () => ({ ...jest.requireActual('../../../src/services/compass'), postCompassAsk: (question: string) => mockAsk(question) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'token' }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: 'route-1' }), useRouter: () => ({ push: jest.fn(), back: jest.fn() }), Stack: { Screen: () => null },
}));
jest.mock('../../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../../src/context/LocationContext'),
  useLocationContext: () => ({ locationState: { permissionStatus: 'denied' }, requestLocation: async () => {}, resolvedLocation: { coords: null } }),
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => ({ userId: 'mai', isAuthed: true, configured: true }),
}));
// NOTE: intentional stubs. The maps are native, and the Safe Return form is an area of its own: only the words it is given belong here.
jest.mock('../../../src/components/RouteMinimapView', () => ({ RouteMinimapView: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../src/components/RouteFullMapModal', () => ({ RouteFullMapModal: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../src/components/safeReturn/SafeReturnSetupSheet', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeReturnSetupSheet: ({ suggestionReason }: { suggestionReason: string }) => <Text>{suggestionReason}</Text> };
});
// NOTE: intentionally exhaustive. Native inset hooks are not there in jest; these are all that the screen uses.
jest.mock('../../../src/hooks/useBottomInset', () => ({ useStickyBarInset: () => ({ inset: 0, onBarLayout: () => {} }), useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));

const stop = (id: string, title: string, lat: number, checkpointStatus = 'pending') => ({
  id, routePlanId: 'route-1', sourceType: 'place', sourceId: null, title, structuredLocation: { label: title, lat, lng: 105.85 }, orderIndex: 0, checkpointStatus,
});
const leg = (id: string, from: string, to: string, mode: string, distanceMeters: number, durationSeconds: number) => ({
  id, routePlanId: 'route-1', fromStopId: from, toStopId: to, distanceMeters, durationSeconds, mode, provider: null, isApproximated: true, safetyNotes: null,
});
const ROUTE = {
  plan: {
    id: 'route-1', ownerUserId: 'linh', tripId: 'trip-1', title: 'Hà Nội', startLocation: null, endLocation: null, routeStyle: 'custom', status: 'draft',
    tripAccommodationLocation: { lat: 21.1, lng: 105.85 }, compassExplanation: 'Hồ Hoàn Kiếm → Phở Thìn', isApproximated: true,
  },
  stops: [stop('s1', 'Highlands', 21.02), stop('s2', 'Phở Thìn', 21.03), stop('s3', 'Bún chả', 21.04, 'skipped')],
  legs: [leg('l1', 's1', 's2', 'walk', 850, 600), leg('l2', 's2', 's3', 'transit', 2400, 4500)],
};
const MEMBERS = { members: [{ userId: 'linh', displayName: '@linh', isOwner: true, avatarUrl: null, role: 'owner', arrivedCount: 0, totalCount: 3 }], totalStops: 3, arrivedCount: 0 };

const WORDS = {
  vi: {
    walk: '🚶 Đi bộ', transit: '🚌 Phương tiện công cộng', start: 'Bắt đầu tuyến đường', arrived: 'Đã đến', skip: 'Bỏ qua điểm dừng',
    reason: 'Tuyến đường của bạn có 3 điểm dừng, tổng thời gian ước tính khoảng 100 phút.',
    question: 'Hãy gợi ý cách điều chỉnh tuyến đường cho các điểm dừng này theo thứ tự: Highlands, Phở Thìn, Bún chả',
    notSkipped: ['Không thể bỏ qua điểm dừng', 'Hãy kiểm tra kết nối rồi thử lại.'],
  },
  ar: {
    walk: '🚶 مشي', transit: '🚌 نقل عام', start: 'بدء المسار', arrived: 'تم الوصول', skip: 'تخطّي المحطة',
    reason: 'في مسارك 3 محطات. المدة الإجمالية المقدّرة: \u2068100 دقيقة\u2069.',
    question: 'اقترح تعديلات على المسار لهذه المحطات بالترتيب: Highlands, Phở Thìn, Bún chả',
    notSkipped: ['تعذّر تخطّي المحطة', 'يُرجى التحقق من الاتصال وإعادة المحاولة.'],
  },
};

describe.each(['vi', 'ar'] as const)('the route screen in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => require('../[id].tsx') as typeof import('../[id].tsx'));
  let sent: { method: string; path: string; body: unknown }[];
  let offline: boolean;

  beforeEach(() => {
    mockAsk.mockClear(); sent = []; offline = false;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = String(url).replace(/^.*\/api\//, '/'); const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        if (offline) throw new TypeError('Network request failed');
        sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      }
      const answer = path.endsWith('/members') ? MEMBERS : method === 'PATCH' ? { ...ROUTE.stops[0], checkpointStatus: 'arrived' } : method === 'POST' ? {} : ROUTE;
      return { ok: true, status: 200, json: async () => answer } as Response;
    });
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('shows no English, and sends the same as in English', async () => {
    const { default: ActiveRouteScreen, render, screen, fireEvent, act, englishOnScreen } = app();
    const { Alert } = require('react-native') as typeof import('react-native');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(<ActiveRouteScreen />);
    expect(await screen.findByText(words.walk)).toBeTruthy();
    expect(screen.getByText(words.transit)).toBeTruthy();
    expect(screen.getByText(words.reason)).toBeTruthy();
    expect(mockAsk.mock.calls).toEqual([[words.question]]);
    expect(englishOnScreen('itinerary')).toEqual([]);

    await act(async () => { fireEvent.press(screen.getByText(words.start)); });
    expect(englishOnScreen('itinerary')).toEqual([]);
    await act(async () => { fireEvent.press(screen.getAllByText(words.arrived)[0]!); });
    expect(sent).toEqual([
      { method: 'POST', path: '/route-plans/route-1/accept', body: null },
      { method: 'PATCH', path: '/route-plans/route-1/stops/s1', body: { checkpointStatus: 'arrived' } },
    ]);

    // The phone says "Network request failed" in every language. The person reads it in theirs.
    offline = true;
    await act(async () => { fireEvent.press(screen.getByLabelText(words.skip)); });
    expect(alert.mock.calls).toEqual([words.notSkipped]);
  });
});
