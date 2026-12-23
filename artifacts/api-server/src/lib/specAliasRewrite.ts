import type { RequestHandler } from "express";

// Spec-path compatibility aliases — rewrite before routing so the canonical
// /api/rent-a-buddy/* handlers serve both URL families.
// Exported so route tests can mount the exact same rewrite and exercise the
// URLs the mobile client actually calls (e.g. /api/buddy-bookings/*).
// The payment routes (routes/rentABuddyPayments.ts) are registered under /api/admin/rent-a-buddy itself. Rewritten, most
// of them answered 404, and holding or releasing a monthly payout reached the older payouts of the same name instead.
const PAYMENT_ADMIN = /^\/api\/admin\/rent-a-buddy\/(?:(?:payouts|payout-accounts|refunds|payments|debts)\/|bookings\/[^/?]+\/payments(?:[/?]|$))/;
// rentABuddySpec registers these two service actions directly under /admin as well.
const SERVICE_ADMIN = /^\/api\/admin\/rent-a-buddy\/services\/[^/?]+\/(?:approve|disable)\/?(?:\?|$)/;
export const specAliasRewrite: RequestHandler = (req, _res, next) => {
  const u = req.url;
  if (PAYMENT_ADMIN.test(u) || SERVICE_ADMIN.test(u)) return next();
  if (/^\/api\/buddy-bookings(\/|$)/.test(u)) {
    req.url = u.replace(/^\/api\/buddy-bookings/, "/api/rent-a-buddy/bookings");
  } else if (/^\/api\/me\/buddy-profile(\/|$)/.test(u)) {
    req.url = u.replace(/^\/api\/me\/buddy-profile/, "/api/rent-a-buddy/me/profile");
  } else if (/^\/api\/admin\/buddy-applications(\/|$)/.test(u)) {
    req.url = u.replace(/^\/api\/admin\/buddy-applications/, "/api/rent-a-buddy/admin/applications");
  } else if (/^\/api\/admin\/buddies(\/|$)/.test(u)) {
    req.url = u.replace(/^\/api\/admin\/buddies/, "/api/rent-a-buddy/admin/buddies");
  } else if (/^\/api\/buddy-profiles(\/|$)/.test(u)) {
    req.url = u.replace(/^\/api\/buddy-profiles/, "/api/rent-a-buddy/buddies");
  } else if (/^\/api\/buddies\//.test(u)) {
    // /api/buddies/:id* → /api/rent-a-buddy/buddies/:id*
    // Note: /api/buddies (no trailing slash) is the list endpoint and is NOT rewritten.
    req.url = u.replace(/^\/api\/buddies\//, "/api/rent-a-buddy/buddies/");
  } else if (/^\/api\/admin\/rent-a-buddy(\/|$)/.test(u)) {
    // /api/admin/rent-a-buddy/* → /api/rent-a-buddy/admin/*
    req.url = u.replace(/^\/api\/admin\/rent-a-buddy/, "/api/rent-a-buddy/admin");
  } else if (/^\/api\/admin\/buddy-bookings(\/|$)/.test(u)) {
    // /api/admin/buddy-bookings/* → /api/rent-a-buddy/admin/bookings/*
    req.url = u.replace(/^\/api\/admin\/buddy-bookings/, "/api/rent-a-buddy/admin/bookings");
  } else if (/^\/api\/admin\/buddy-payouts(\/|$)/.test(u)) {
    // /api/admin/buddy-payouts/* → /api/rent-a-buddy/admin/payouts/*
    req.url = u.replace(/^\/api\/admin\/buddy-payouts/, "/api/rent-a-buddy/admin/payouts");
  } else if (/^\/api\/admin\/buddy-reports(\/|$)/.test(u)) {
    // /api/admin/buddy-reports → /api/rent-a-buddy/admin/buddy-reports
    req.url = u.replace(/^\/api\/admin\/buddy-reports/, "/api/rent-a-buddy/admin/buddy-reports");
  } else if (/^\/api\/me\/buddy-bookings(\/|$)/.test(u)) {
    req.url = u.replace(/^\/api\/me\/buddy-bookings/, "/api/rent-a-buddy/bookings");
  }
  next();
};

