import type { SupabaseClient } from "@supabase/supabase-js";
import { NotificationService } from "../notifications/NotificationService.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js"; import { noticeLocales } from "../notifications/noticeLanguage.js";

const events: Record<string, string> = {
  accept: "rent_buddy.offer_accepted",
  handoff_review: "rent_buddy.handoff_review",
  confirm: "rent_buddy.appointment_confirmed",
  withdraw: "rent_buddy.booking_declined",
  release: "rent_buddy.booking_cancelled_by_buddy",
};

/** Lease one page of committed events. A crashed worker can retry the canonical
 * in-app insert under the same notification id. Push follows notification preferences. */
export async function deliverAppointmentNotices(db: SupabaseClient, offerId?: string) {
  const { data, error } = await db.rpc("rab_claim_appointment_notices", { p_offer: offerId ?? null });
  if (error) throw error;
  const service = new NotificationService(db),
    router = new NotificationRouter(db), locales = await noticeLocales(db, (data ?? []).map((notice: { recipient: string }) => notice.recipient));
  for (const notice of data ?? []) {
    if (notice.current) {
      const result = await service.createDetailed({
        idempotentId: notice.id,
        causalEventId: notice.id,
        userId: notice.recipient, locale: locales.get(notice.recipient),
        eventType: events[notice.action],
        sourceType: "booking",
        sourceId: notice.offer_id,
        params: { bookingId: notice.offer_id },
      });
      if (result.row) await router.route(result.row);
      if (result.refusal === "insert_failed") {
        const existing = await db
          .from("notifications")
          .select("id")
          .eq("id", notice.id)
          .eq("user_id", notice.recipient)
          .maybeSingle();
        if (existing.error || !existing.data) continue;
      }
    }
    const saved = await db
      .from("rab_appointment_notices")
      .update({ processed_at: new Date().toISOString() })
      .eq("id", notice.id)
      .eq("lease", notice.lease);
    if (saved.error) throw saved.error;
  }
}
