type BookingWrite = "start" | "event" | "reported" | "checkin" | "terms" | "addons";

// A trigger can refuse a later write after the previous request committed.
// Tell the caller what was saved without exposing the database error or hint.
export function bookingChangeRefusal(
  failure: { code?: string; message: string; details?: string },
  write: BookingWrite,
) {
  if (failure.code !== "P0001") return null;
  const error = failure.message;
  if (write === "start" && error === "booking_start_blocked") {
    const message = failure.details === "payment_unresolved"
      ? "Wait for the payment to finish before starting this booking."
      : failure.details === "finance_answer_required"
        ? "Payment status is unavailable. Check it before starting this booking."
        : failure.details === "reconfirmation_open"
          ? "Resolve the pending booking change before starting."
          : "Review the booking before starting.";
    return { error, message };
  }
  if (error === "booking_no_show_blocked") {
    if (write === "event") return { error, reportRecorded: false, message: "Resolve the pending booking change before reporting a no-show." };
    if (write === "reported") return { error, reportRecorded: true, message: "Your report was saved. The grace period could not start while a booking change is pending." };
    if (write === "checkin") return { error, checkinRecorded: true, message: "Your safety check-in was saved. The grace period could not start while a booking change is pending." };
  }
  if (write === "terms" && error === "booking_terms_change_blocked") {
    return { error, message: "Resolve the pending booking change before changing these terms." };
  }
  if (write === "addons" && error === "booking_addons_payment_pending") {
    return { error, message: "This booking already has a payment or one in progress. Check its status before adding paid extras." };
  }
  if (error === "booking_price_change_unrecorded") {
    if (write === "terms" || write === "addons") return { error, message: "Request a change to the agreed price before continuing." };
  }
  return null;
}
