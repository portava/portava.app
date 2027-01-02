/** A host types a day, a clock time and minutes; the server still gets instants and seconds. */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

// NOTE: only whose draft it is; nothing is saved here.
jest.mock("../../../../context/SessionContext.tsx", () => ({ useSession: () => ({ userId: "me" }) }));

import { MinutesInput, WhenInput } from "../PlainInputs.tsx";
import { Schedule } from "../../../sharedMoments/RoamOutingsPanel.tsx";

/** The year these dates lie in: always 14 years ahead, so that none of them is ever over. */
const YEAR = new Date().getFullYear() + 14;
const iso = (day: number, hour: number, minute = 0) => new Date(YEAR, 5, day, hour, minute).toISOString();
const type = (field: string, day: string, time: string) => Promise.resolve(fireEvent.changeText(screen.getByTestId(`${field}-date`), day))
  .then(() => fireEvent.changeText(screen.getByTestId(`${field}-time`), time));

it("shows a served time on this phone's clock and gives the typed one back as an instant", async () => {
  const set = jest.fn();
  await render(<WhenInput label="Meet by" value={iso(1, 18, 30)} set={set} testID="until" />);
  expect(screen.getByTestId("until-date").props.value).toBe(`${YEAR}-06-01`);
  expect(screen.getByTestId("until-time").props.value).toBe("18:30");
  await fireEvent.changeText(screen.getByTestId("until-time"), "19:15");
  expect(set).toHaveBeenLastCalledWith(iso(1, 19, 15));
  await fireEvent.changeText(screen.getByTestId("until-time"), "19:");
  expect(set).toHaveBeenLastCalledWith("");
  expect(screen.getByTestId("until-problem")).toBeTruthy();
});

it("takes over a restored value, and leaves the typed text alone otherwise", async () => {
  const set = jest.fn();
  const { rerender } = await render(<WhenInput label="End" value="" set={set} testID="end" />);
  await fireEvent.changeText(screen.getByTestId("end-date"), `${YEAR}-06-0`);
  await rerender(<WhenInput label="End" value="" set={set} testID="end" />);
  expect(screen.getByTestId("end-date").props.value).toBe(`${YEAR}-06-0`);
  await rerender(<WhenInput label="End" value={iso(3, 9)} set={set} testID="end" />);
  expect(screen.getByTestId("end-date").props.value).toBe(`${YEAR}-06-03`);
  expect(screen.getByTestId("end-time").props.value).toBe("09:00");
});

it.each([["15", "900"], ["1.5", "90"], ["1,5", "90"], ["0", "0"], ["", ""], ["a", ""]])("minutes %p are sent as %p seconds", async (typed, seconds) => {
  const set = jest.fn();
  await render(<MinutesInput label="Minutes" value="600" set={set} />);
  expect(screen.getByLabelText("Minutes").props.value).toBe("10");
  await fireEvent.changeText(screen.getByLabelText("Minutes"), typed);
  expect(set).toHaveBeenLastCalledWith(seconds);
  expect(screen.getByLabelText("Minutes").props.value).toBe(typed);
});

it("schedules an outing from plain fields", async () => {
  const save = jest.fn();
  await render(<Schedule save={save} busy={false} members={[]} />);
  await fireEvent.changeText(screen.getByLabelText("Meeting point"), "East entry");
  await fireEvent.changeText(screen.getByLabelText("Guest places"), "4");
  await fireEvent.press(screen.getByText("Schedule outing"));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText(/Fill in the meeting point/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Minutes a freed place is held for the next in line"), "10");
  await fireEvent.changeText(screen.getByLabelText("Minutes guests have to confirm a changed meeting"), "30");
  await type("outing-startsAt", `${YEAR}-06-02`, "18:00");
  await type("outing-endsAt", `${YEAR}-06-02`, "21:00");
  await type("outing-requestUntil", `${YEAR}-06-02`, "16:00");
  await type("outing-decisionUntil", `${YEAR}-06-02`, "17:00");
  await type("outing-meetUntil", `${YEAR}-06-02`, "18:15");
  await fireEvent.press(screen.getByText("Schedule outing"));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    meeting: "East entry", capacity: 4, holdSeconds: 600, reconfirmSeconds: 1800,
    startsAt: iso(2, 18), endsAt: iso(2, 21), requestUntil: iso(2, 16), decisionUntil: iso(2, 17), meetUntil: iso(2, 18, 15),
  }));
});
