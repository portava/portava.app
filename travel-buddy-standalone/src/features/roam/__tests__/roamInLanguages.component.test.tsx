/**
 * Roam in the languages of the app: finding an outing, asking for places, hosting, and what became of an interrupted
 * request. The words for states and results are the reader's, and the commands sent are the same in every language.
 */
import React from "react";
import { inLanguage } from "../../../i18n/testing/inLanguage.ts";
import type { RoamOuting } from "../../../services/roamOutings.ts";

jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useFocusEffect: (cb: () => () => void) => require("react").useEffect(cb, [cb]),
  router: { ...jest.requireActual("expo-router").router, push: jest.fn() },
  useLocalSearchParams: () => ({}),
}));
jest.mock("../../../context/SessionContext.tsx", () => ({
  ...jest.requireActual("../../../context/SessionContext.tsx"),
  useSession: () => ({ userId: "me" }),
}));
jest.mock("../../../context/FeatureFlagsContext.tsx", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext.tsx"),
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock("../../../services/roamRecovery.ts", () => ({
  ...jest.requireActual("../../../services/roamRecovery.ts"),
  pendingRoamOutings: jest.fn(),
  pendingSubmissions: jest.fn(),
}));
jest.mock("../../../services/roamOutings.ts", () => ({
  ...jest.requireActual("../../../services/roamOutings.ts"),
  actOnOuting: jest.fn(),
  cohostInvites: jest.fn(async () => ({ invites: [] })),
  myLivePlans: jest.fn(),
  myRoamWithdrawals: jest.fn(async () => ({ items: [] })),
  openUpcomingPlans: jest.fn(),
  resolveRoamAction: jest.fn(),
}));

const CARD = {
  id: "future", place: "Hồ Gươm", activity: "Đi bộ", meeting: "Tháp Rùa", checkpoint: 3, upcoming: true,
  waitlist: false, remaining: 1, party: 2, card: "scheduled-token",
  startsAt: "2040-06-01T10:00:00Z", meetUntil: "2040-06-01T10:15:00Z", requestUntil: "2040-06-01T09:50:00Z",
};
const outing = (over: Partial<RoamOuting>): RoamOuting => ({
  id: "o", meeting: "Tháp Rùa", startsAt: "2040-06-01T10:00:00Z", endsAt: "2040-06-01T12:00:00Z", checkpoint: 3,
  capacity: 8, remaining: 4, active: true, open: true, started: false, allowLate: true, waitlistEnabled: true, canRequest: true,
  requestUntil: "2040-06-01T09:50:00Z", decisionUntil: "2040-06-01T09:55:00Z", meetUntil: "2040-06-01T10:15:00Z",
  host: false, hostId: "h", cohosts: null, holdSeconds: 60, reconfirmSeconds: 60, myRole: "guest", mine: null, queue: null, ...over,
});
const party = (state: NonNullable<RoamOuting["mine"]>["state"], size: number) =>
  ({ requestId: "request-" + state, party: size, checkpoint: 3, deadline: "2040-06-01T09:40:00Z", state });

const WORDS = {
  en: {
    size: "2", offered: (start: string, until: string) => `Starts ${start}. 1 place available. Meet at Tháp Rùa before ${until}.`, ask: "Request 2 places", result: "The host received the party request.",
    mine: "Pending for 2", waiting: "@lan · 3 guests · waitlisted", offer: "Offer 3 places",
    interrupted: "Tháp Rùa. Your party checked in. Your party of 2 is withdrawn.",
  },
  vi: {
    size: "2", offered: (start: string, until: string) => `Bắt đầu ${start}. Còn 1 chỗ. Gặp nhau tại Tháp Rùa trước ${until}.`, ask: "Yêu cầu 2 chỗ", result: "Người tổ chức đã nhận được yêu cầu của nhóm.",
    mine: "Đang chờ duyệt · 2 người", waiting: "@lan · 3 khách · đang trong danh sách chờ", offer: "Đề nghị 3 chỗ",
    interrupted: "Tháp Rùa. Nhóm của bạn đã check-in. Nhóm 2 người của bạn: đã rút.",
  },
  ar: {
    size: "٢", offered: (start: string, until: string) => `تبدأ ${start}. مقعد واحد متاح. اللقاء في Tháp Rùa قبل ${until}.`, ask: "طلب مقعدين", result: "استلم المضيف طلب المجموعة.",
    mine: "بانتظار الموافقة · شخصان", waiting: "@lan · 3 ضيوف · في قائمة الانتظار", offer: "تقديم عرض بـ 3 مقاعد",
    interrupted: "Tháp Rùa. تم تسجيل وصول مجموعتك. حالة مجموعتك (شخصان): تم السحب.",
  },
};

jest.setTimeout(30000);
describe.each(["en", "vi", "ar"] as const)("Roam in %s", (locale) => {
  const app = inLanguage(locale, () => ({
    LivePlans: (require("../../../../app/roam/live-plans.tsx") as typeof import("../../../../app/roam/live-plans.tsx")).default,
    ...require("../InterruptedRoamActions.tsx") as typeof import("../InterruptedRoamActions.tsx"),
    service: require("../../../services/roamOutings.ts") as jest.Mocked<typeof import("../../../services/roamOutings.ts")>,
    recovery: require("../../../services/roamRecovery.ts") as jest.Mocked<typeof import("../../../services/roamRecovery.ts")>,
    ...require("../../../i18n/index.ts") as typeof import("../../../i18n/index.ts"), ...require("../../../lib/dateTime/dayTime.ts") as typeof import("../../../lib/dateTime/dayTime.ts"),
  }));
  const words = WORDS[locale];
  const plain = () => ({ normalizer: app().withoutMarks });
  const tap = async (text: string) => {
    const { act, fireEvent, screen } = app();
    await act(async () => { fireEvent.press(screen.getByText(text, plain())); });
  };
  const edit = async (label: string, text: string) => {
    const { act, fireEvent, screen } = app();
    await act(async () => { fireEvent.changeText(screen.getByLabelText(label), text); });
  };
  const noEnglish = () => { if (locale !== "en") expect(app().englishOnScreen("gems")).toEqual([]); };
  beforeEach(() => {
    const { recovery } = app();
    recovery.pendingRoamOutings.mockResolvedValue([]);
    recovery.pendingSubmissions.mockResolvedValue([]);
  });

  it("finds an outing, asks for places and answers a waiting party", async () => {
    const { LivePlans, service, render, screen, tr, dayTime } = app();
    service.openUpcomingPlans.mockResolvedValue({ cards: [CARD] });
    service.actOnOuting.mockResolvedValue({ outcome: "pending", party: 2 });
    const hosted = outing({
      id: "hosted", meeting: "Cầu Thê Húc", host: true, myRole: "host",
      queue: [{ ...party("waitlisted", 3), bookerId: "lan-id", bookerHandle: "lan" }],
    });
    service.myLivePlans.mockResolvedValue({ outings: [outing({ mine: party("pending", 2) }), hosted] });
    await render(<LivePlans />);
    noEnglish();
    await edit(tr("gems.city2"), "Hà Nội");
    await edit(tr("gems.partySize"), words.size);
    await tap(tr("gems.showUpcomingOutings"));
    expect(service.openUpcomingPlans).toHaveBeenCalledWith("Hà Nội", 2, undefined);
    const moment = (iso: string) => app().withoutMarks(dayTime(iso));
    expect(screen.getByText(words.offered(moment(CARD.startsAt), moment(CARD.meetUntil)), plain())).toBeTruthy();
    noEnglish();

    await tap(words.ask);
    expect(service.actOnOuting).toHaveBeenLastCalledWith(CARD, { action: "request", party: 2, card: "scheduled-token" });
    for (const text of [words.result, words.mine, words.waiting]) expect(screen.getByText(text, plain())).toBeTruthy();
    noEnglish();

    await tap(words.offer);
    expect(service.actOnOuting).toHaveBeenLastCalledWith(hosted, { action: "offer", requestId: "request-waitlisted", bookerId: "lan-id", party: 3 });
  });

  it("says what became of an interrupted request", async () => {
    const { InterruptedRoamActions, recovery, service, render, screen, tr } = app();
    recovery.pendingRoamOutings.mockResolvedValue(["abcdefgh-outing"]);
    service.resolveRoamAction.mockResolvedValue({ receipt: { outcome: "checked_in" }, current: outing({ mine: party("withdrawn", 2) }) });
    await render(<InterruptedRoamActions />);
    await tap(app().withoutMarks(tr("gems.checkInterruptedRequest")));
    expect(service.resolveRoamAction).toHaveBeenCalledWith("me", "abcdefgh-outing");
    expect(screen.getByText(words.interrupted, plain())).toBeTruthy();
    noEnglish();
  });
});
