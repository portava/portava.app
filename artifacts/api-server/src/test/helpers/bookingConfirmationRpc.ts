type Booking = { id: string; traveler_id: string; status: string };

export function bookingConfirmationRpc(
  findBooking: (id: string) => Booking | undefined,
  recordEvent: (event: Record<string, string>) => void,
) {
  return async (name: string, args: Record<string, string>) => {
    if (name !== "confirm_traveler_booking_service") {
      return { data: null, error: { code: "PGRST202", message: `Unknown fixture RPC ${name}` } };
    }
    const booking = findBooking(args.p_booking!);
    if (!booking || booking.traveler_id !== args.p_traveler || booking.status !== args.p_from_status ||
        !["in_progress", "completed_pending_traveler_confirmation"].includes(booking.status)) {
      return { data: [], error: null };
    }
    const now = new Date().toISOString();
    const previous = booking.status;
    Object.assign(booking, { status: "completed", updated_at: now, ...(previous === "in_progress" ? { completed_at: now } : {}) });
    recordEvent({ booking_id: booking.id, actor_user_id: booking.traveler_id, from_status: previous, to_status: "completed",
      event: previous === "in_progress" ? "completed" : "traveler_confirmed" });
    return { data: [{ id: booking.id }], error: null };
  };
}
