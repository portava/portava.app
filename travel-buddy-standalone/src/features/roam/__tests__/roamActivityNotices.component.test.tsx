// The Roam notices the owner added on 2026-12-22: a request to join that stopped (three reasons for the person who sent
// it, one text for the other members of the group) and hosts that changed. Each shows a label and one line that says
// what happened and what to do. The texts follow the owner's decisions of 2026-12-23: no promise that a person will
// follow up, and after the time to confirm the group is no longer on the outing.
import React from "react";
import { render, screen } from "@testing-library/react-native";
import Activity from "../../../../app/roam/activity.tsx";
import { fetchOwnedApi } from "../../../services/ownedApiRequest.ts";

jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useFocusEffect: (cb: () => () => void) => require("react").useEffect(cb, [cb]),
}));
jest.mock("../../../context/SessionContext", () => ({
  ...jest.requireActual("../../../context/SessionContext"),
  useSession: () => ({ userId: "viewer" }),
}));
jest.mock("../../../context/FeatureFlagsContext", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext"),
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock("../../../services/ownedApiRequest", () => ({
  ...jest.requireActual("../../../services/ownedApiRequest"),
  fetchOwnedApi: jest.fn(),
}));

const request = jest.mocked(fetchOwnedApi);
const listed = (topics: string[]) =>
  ({ ok: true, status: 200, json: async () => ({ nextCursor: null, items: topics.map((topic, n) => ({ id: "n" + n, object: "outing-" + n, kind: "outing", topic, sent: "2026-12-23T12:00:00Z" })) }) }) as Response;
beforeEach(() => jest.clearAllMocks());

const TEXTS: Array<[topic: string, label: string, line: RegExp]> = [
  ["hosts_changed", "Hosts changed: confirm again", /Everyone in your group must confirm again\..*no longer on the outing\./],
  ["request_expired", "Request not sent", /not sent in time, so nothing was requested or charged\. Send it again from your trip\./],
  ["request_revoked", "Request stopped", /changed before your request was sent, so nothing was requested or charged\. Everyone in your group needs to approve again\./],
  ["request_review", "Request needs a check", /Do not send it again yet\..*contact support\./],
  ["request_unfinished", "Request not completed", /^Your request to join was not completed\. Open the outing to see where it stands before you send it again\.$/],
  ["group_request_stopped", "Group request stopped", /^Your group's request to join this outing was stopped\. Open the outing to see whether you need to approve again\.$/],
];

it("shows a label and a line that says what to do for each of the six new notices", async () => {
  request.mockResolvedValueOnce(listed(TEXTS.map(([topic]) => topic)));
  await render(<Activity />);
  for (const [, label, line] of TEXTS) {
    await screen.findByText(label);
    expect(screen.getByText(line)).toBeTruthy();
  }
});

it("promises nobody a reply from a person, and does not say a place is 'released'", async () => {
  request.mockResolvedValueOnce(listed(TEXTS.map(([topic]) => topic)));
  await render(<Activity />);
  await screen.findByText("Request needs a check");
  expect(screen.queryByText(/our team|we will contact|hear from us|released/i)).toBeNull();
});

it("keeps the earlier notices as they were (a label, no second line), and gives a topic it does not know a plain label instead of an empty row", async () => {
  request.mockResolvedValueOnce(listed(["meeting_point", "a_topic_from_a_newer_server"]));
  await render(<Activity />);
  await screen.findByText("Meeting updated");
  expect(screen.getByText("Roam activity", { exact: true })).toBeTruthy();
  expect(screen.queryByText(/nothing was requested or charged|confirm again/)).toBeNull();
});

// Reviews N71 and N74: where the reason is not known, and for the other members of the group (who get one text for
// every reason), the line claims no reason, no "nothing was requested", and nothing about sending again.
it("the neutral notice and the members' notice claim nothing that is true for only some of the reasons", async () => {
  request.mockResolvedValueOnce(listed(["request_unfinished", "group_request_stopped"]));
  await render(<Activity />);
  await screen.findByText("Request not completed");
  expect(screen.queryByText(/nothing was requested|charged|hosts or your trip|can send it again|Everyone in your group/)).toBeNull();
});

