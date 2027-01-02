import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireUser } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { requireAdmin } from '../lib/requireAdmin.js'; import { refusedOwnBuddy } from '../lib/adminOwnCases.js';
import { canMessage } from '../lib/messagingPermissions.js';
import { fetchBlockedSet } from '../lib/blocks.js'; import { ofOpenAccounts } from '../lib/buddyOfferAudience.js';
import { requireBuddyPaymentReadyToPublish } from '../services/payments/bookingPayments/recipientReadiness.js';
import { readTripWindows } from '../domain/trips/services/TripFreedomConsumers.js';
import {
  studioContent,
  radarPrefs,
  gapBrief,
  introBrief,
  label,
} from '../services/rentBuddy/MarketplaceForms.js';
import { checkRentBuddyAccess } from './rentABuddyRollout.js';
import { bookingCouldFollow, requireRentBuddyEnabled } from './rentABuddy.js';

const router = Router();
type Context = { db: any; actor: string; req: Request; res: Response };
type Handler = (c: Context) => Promise<unknown>;
function endpoint(handler: Handler, staff = false) {
  return async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    const admin = staff ? await requireAdmin(req, res) : null;
    const auth = staff ? null : await requireUser(req, res);
    if (!admin && !auth) return;
    const db = admin?.sc ?? getServiceClient();
    if (!db) return res.status(503).json({ error: 'temporarily_unavailable' });
    try {
      const data = await handler({ db, actor: admin?.userId ?? auth!.user.id, req, res });
      if (!res.headersSent) return res.json({ data });
      return;
    } catch (e) {
      if (e instanceof z.ZodError)
        return res
          .status(400)
          .json({ error: 'invalid_fields', fields: e.issues.map((i) => i.path.join('.')) });
      const reason = e instanceof Error ? e.message : '';
      const possible = [
        'edition_changed',
        'market_unavailable',
        'studio_unavailable',
        'gap_unavailable',
        'gap_changed',
        'gap_plan_changed',
        'intro_unavailable',
        'intro_changed',
        'completed_outing_required',
        'resource_unavailable',
        'market_not_ready',
      ];
      if (possible.includes(reason)) return res.status(409).json({ error: reason });
      return res.status(503).json({ error: 'temporarily_unavailable' });
    }
  };
}
async function read(q: any) {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}
const uuid = z.string().uuid();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/);
const noResource = () => {
  throw new Error('resource_unavailable');
};
async function provider(db: any, actor: string) {
  return (
    (await read(
      db
        .from('rent_buddy_profiles')
        .select('id,user_id,city,country,categories,status,admin_status')
        .eq('user_id', actor)
        .eq('status', 'active')
        .maybeSingle(),
    )) ?? noResource()
  );
}
router.get(
  '/studio',
  endpoint(async ({ db, actor }) => {
    const b = await provider(db, actor);
    return read(
      db
        .from('rab_experience_editions')
        .select('*')
        .eq('buddy_id', b.id)
        .order('created_at', { ascending: false })
        .limit(150),
    );
  }),
);
router.get(
  '/studio/catalog',
  endpoint(async ({ db, actor }) => {
    const b = await provider(db, actor);
    return read(
      db
        .from('rent_buddy_packages')
        .select(
          'id,title,description,category,city,duration_h,price_usd,max_group,included_stops,included_services,meetup_rules',
        )
        .eq('buddy_id', b.id)
        .is('rab_studio_edition', null)
        .order('created_at', { ascending: false })
        .limit(100),
    );
  }),
);
const edit = z
  .object({
    series: uuid,
    edition: z.number().int().nonnegative(),
    action: z.enum(['save', 'submit', 'pause', 'retire']),
    content: studioContent.optional(),
  })
  .strict();
router.post(
  '/studio',
  endpoint(async ({ db, actor, req, res }) => {
    const x = edit.parse(req.body);
    if (x.action === 'save' && !x.content) throw new Error('edition_changed');
    if (
      x.action === 'submit' &&
      (!(await requireRentBuddyEnabled(db, res)) ||
        !(await requireBuddyPaymentReadyToPublish(db, res, actor)))
    )
      return;
    return read(
      db.rpc('rab_studio_edit', {
        p_actor: actor,
        p_series: x.series,
        p_expected: x.edition,
        p_action: x.action,
        p_body: x.content ?? {},
      }),
    );
  }),
);
router.get(
  '/studio/moderation',
  endpoint(
    async ({ db }) =>
      read(
        db
          .from('rab_experience_editions')
          .select('*')
          .eq('state', 'submitted')
          .order('created_at')
          .limit(100),
      ),
    true,
  ),
);
router.post(
  '/studio/moderation',
  endpoint(async ({ db, actor, req, res }) => {
    const x = z
      .object({
        series: uuid,
        edition: z.number().int().positive(),
        action: z.enum(['approve', 'return']),
        note: label.optional(),
      })
      .strict()
      .parse(req.body);
    if (x.action === 'return' && !x.note) throw new Error('edition_changed');
    const ed = await read(
      db
        .from('rab_experience_editions')
        .select('buddy_id')
        .eq('series', x.series)
        .eq('edition', x.edition)
        .maybeSingle(),
    );
    // Approving one publishes a package of that Buddy: nobody decides about their own, either way.
    if (ed && (await refusedOwnBuddy(req, res, db, actor, 'rent_buddy_profiles', ed.buddy_id))) return;
    if (x.action === 'approve') {
      if (!ed) return noResource();
      const b = await read(db.from('rent_buddy_profiles').select('user_id').eq('id', ed.buddy_id).single());
      const pub = await read(
        db
          .from('rab_experience_editions')
          .select('content')
          .eq('series', x.series)
          .eq('edition', x.edition)
          .single(),
      );
      const access = await checkRentBuddyAccess({
        sc: db,
        userId: b.user_id,
        city: pub.content.market,
        category: pub.content.service,
        action: 'book',
      });
      if (!access.allowed) throw new Error('market_not_ready');
      if (
        !(await requireRentBuddyEnabled(db, res)) ||
        !(await requireBuddyPaymentReadyToPublish(db, res, b.user_id))
      )
        return;
    }
    return read(
      db.rpc('rab_studio_edit', {
        p_actor: actor,
        p_series: x.series,
        p_expected: x.edition,
        p_action: x.action,
        p_body: { note: x.note },
      }),
    );
  }, true),
);
router.get(
  '/radar',
  endpoint(async ({ db, actor }) => {
    const b = await provider(db, actor);
    const prefs = await read(db.from('rab_radar_preferences').select('*').eq('buddy_id', b.id).maybeSingle());
    return { prefs, services: b.categories ?? [], market: b.city };
  }),
);
router.post(
  '/radar',
  endpoint(async ({ db, actor, req }) => {
    const b = await provider(db, actor);
    const x = radarPrefs.parse(req.body);
    if (x.services.some((s) => !b.categories?.includes(s))) throw new Error('market_unavailable');
    await read(
      db.from('rab_radar_preferences').upsert({
        buddy_id: b.id,
        enabled: x.enabled,
        notify: x.notify,
        radius_km: x.radiusKm,
        zone: x.zone,
        opens: x.opens,
        closes: x.closes,
        services: x.services,
        daily_limit: x.dailyLimit,
      }),
    );
    return { saved: true };
  }),
);
router.get(
  '/insights',
  endpoint(async ({ db, actor, req }) => {
    const id = (await provider(db, actor)).id;
    const [metrics, gaps] = await Promise.all([
      read(db.rpc('rab_private_insights', { p_buddy: id, p_month: month.parse(req.query.month) })),
      read(db.rpc('rab_schedule_gaps', { p_buddy: id })),
    ]);
    return { ...metrics, gaps };
  }),
);
router.get(
  '/staffing',
  endpoint(async ({ db, req }) => {
    const m = month.parse(req.query.month);
    return {
      demand: await read(db.rpc('rab_unmet_demand', { p_month: m })),
      cases: await read(
        db.from('rab_staffing_cases').select('id,market,service,state,action,demand_count').eq('month', m),
      ),
    };
  }, true),
);
router.post(
  '/staffing',
  endpoint(async ({ db, actor, req }) => {
    const x = z
      .object({ market: label, service: label, month, action: label, close: z.boolean() })
      .strict()
      .parse(req.body);
    return read(
      db.rpc('rab_staffing_action', {
        p_actor: actor,
        p_market: x.market,
        p_service: x.service,
        p_month: x.month,
        p_action: x.action,
        p_close: x.close,
      }),
    );
  }, true),
);
router.get(
  '/trip-options',
  endpoint(async ({ db, actor }) => {
    const owned = await read(db.from('trips').select('id,title').eq('owner_id', actor).limit(100));
    const member = await read(
      db
        .from('trip_members')
        .select('permissions,trips(id,title)')
        .eq('user_id', actor)
        .eq('status', 'accepted').neq('role', 'invited')
        .limit(100),
    ).then((rows) => rows.filter((m: any) => m.permissions?.access !== 'retained_record_only'));
    return [
      ...new Map(
        [...owned, ...member.map((m: any) => m.trips).filter(Boolean)].map((t) => [t.id, t]),
      ).values(),
    ];
  }),
);
async function tripWindows(db: any, actor: string, trip: string) {
  const tripRow =
    (await read(db.from('trips').select('version').eq('id', trip).maybeSingle())) ?? noResource();
  const result = await readTripWindows(db, trip, actor);
  if (!result.ok) throw new Error('gap_unavailable');
  return {
    version: tripRow.version,
    windows: result.projection.windows
      .filter((w) => !!w.beforeCommitmentId && Date.parse(w.endsAt) > Date.now())
      .map((w) => ({ id: w.id, start: w.beginsAt, end: w.endsAt })),
  };
}
router.get(
  '/gaps',
  endpoint(async ({ db, actor, req }) => {
    const trip = uuid.parse(req.query.trip);
    const active = await read(
      db
        .from('rab_pilot_markets')
        .select('id')
        .lte('begins_at', new Date().toISOString())
        .gt('ends_at', new Date().toISOString())
        .limit(1),
    );
    if (!active.length) return { windows: [] };
    const result = await tripWindows(db, actor, trip);
    const windows = await Promise.all(
      result.windows.slice(0, 25).map(async (w) => {
        const assignment = await read(
          db.rpc('rab_trial_assign', {
            p_actor: actor,
            p_trip: trip,
            p_window: w.id,
            p_experiment: 'gap',
            p_start: w.start,
            p_end: w.end,
          }),
        );
        if (assignment)
          await read(
            db
              .from('rab_pilot_enrollments')
              .update({ window_start: w.start, window_end: w.end })
              .eq('id', assignment.id)
              .is('window_start', null),
          );
        return { ...w, assignment };
      }),
    );
    return { windows: windows.filter((w) => w.assignment) };
  }),
);
router.post(
  '/gaps',
  endpoint(async ({ db, actor, req, res }) => {
    if (!(await requireRentBuddyEnabled(db, res))) return;
    const x = z
      .object({
        enrollment: uuid,
        recovery: uuid.optional(),
        startsAt: z.string().datetime({ offset: true }),
        returnBy: z.string().datetime({ offset: true }),
        shared: gapBrief,
        approved: z.literal(true),
      })
      .strict()
      .parse(req.body);
    const mayFollow = await bookingCouldFollow(db, res, {
      userId: actor,
      city: x.shared.city,
      category: x.shared.service,
      groupSize: x.shared.party,
      durationH: x.shared.minutes / 60,
      by: 'offer', // it becomes a posted request, so the same has to hold for it
    });
    if (!mayFollow) return;
    const e =
      (await read(
        db
          .from('rab_pilot_enrollments')
          .select('*')
          .eq('id', x.enrollment)
          .eq('traveler', actor)
          .eq('arm', 'gap')
          .maybeSingle(),
      )) ?? noResource();
    const windows = await tripWindows(db, actor, e.trip_id);
    const w = windows.windows.find((w) => w.id === e.window_id);
    if (
      !w ||
      Date.parse(x.startsAt) < Date.parse(w.start) ||
      Date.parse(x.returnBy) > Date.parse(w.end) ||
      Date.parse(x.startsAt) + x.shared.minutes * 60000 > Date.parse(x.returnBy)
    )
      throw new Error('gap_changed');
    if (x.recovery) {
      const prior = await read(
        db
          .from('rent_buddy_bookings')
          .select('trip_id,traveler_id')
          .eq('id', x.recovery)
          .eq('traveler_id', actor)
          .maybeSingle(),
      );
      if (prior?.trip_id !== e.trip_id) noResource();
    }
    const request = x.recovery
      ? await read(
          db.rpc('rab_reopen_gap', {
            p_actor: actor,
            p_booking: x.recovery,
            p_version: windows.version,
            p_window: w.id,
            p_start: x.startsAt,
            p_return: x.returnBy,
            p_shared: x.shared,
          }),
        )
      : await read(
          db.rpc('rab_open_gap', {
            p_actor: actor,
            p_request: e.id,
            p_trip: e.trip_id,
            p_version: windows.version,
            p_window: w.id,
            p_start: x.startsAt,
            p_return: x.returnBy,
            p_shared: x.shared,
          }),
        );

    const { notifyEligibleBuddies } = await import('./rentABuddyMarketplace.js');
    await notifyEligibleBuddies(db, {
      id: request,
      city: x.shared.city,
      category: x.shared.service,
      traveler_id: actor,
    });
    return { requestId: request };
  }),
);
router.post(
  '/gap-feedback',
  endpoint(async ({ db, actor, req }) => {
    const answer = z.enum(['yes', 'no', 'skipped', 'unknown']);
    const x = z.object({ booking: uuid, goals: answer, onTime: answer }).strict().parse(req.body);
    const b = await read(
      db
        .from('rent_buddy_bookings')
        .select('id,rab_gap_receipt')
        .eq('id', x.booking)
        .eq('traveler_id', actor)
        .eq('status', 'completed')
        .maybeSingle(),
    );
    if (!b) noResource();
    if (!b.rab_gap_receipt) {
      const trial = await read(
        db
          .from('rab_trial_booking_outcomes')
          .select('booking_id')
          .eq('booking_id', b.id)
          .eq('traveler_id', actor)
          .limit(1),
      );
      if (!trial.length) noResource();
    }
    await read(
      db
        .from('rab_gap_feedback')
        .upsert(
          { booking_id: b.id, goals: x.goals, on_time: x.onTime },
          { onConflict: 'booking_id', ignoreDuplicates: true },
        ),
    );
    return read(db.from('rab_gap_feedback').select('goals,on_time').eq('booking_id', b.id).single());
  }),
);
router.get(
  '/gap-outcome',
  endpoint(async ({ db, actor, req }) => {
    const id = uuid.parse(req.query.booking);
    const b =
      (await read(
        db
          .from('rent_buddy_bookings')
          .select('trip_id,rab_gap_receipt,status')
          .eq('id', id)
          .eq('traveler_id', actor)
          .maybeSingle(),
      )) ?? noResource();
    const rows = await read(
      db
        .from('rab_trial_booking_outcomes')
        .select('booking_id')
        .eq('booking_id', id)
        .eq('traveler_id', actor)
        .limit(1),
    );
    return { eligible: !!b.rab_gap_receipt || !!rows.length, trip: b.trip_id, receipt: b.rab_gap_receipt };
  }),
);
router.get(
  '/trial-report',
  endpoint(
    async ({ db }) => ({
      outcomes: await read(db.rpc('rab_trial_report')),
      operations: await read(db.rpc('rab_trial_operations')),
    }),
    true,
  ),
);
router.post(
  '/proposal-effort',
  endpoint(async ({ db, actor, req }) => {
    const x = z
      .object({
        id: uuid,
        request: uuid,
        seconds: z.number().int().min(0).max(86400),
        outcome: z.enum(['submitted', 'abandoned']),
      })
      .strict()
      .parse(req.body);
    const b = await provider(db, actor);
    const delivery = await read(
      db
        .from('rab_radar_deliveries')
        .select('request_id')
        .eq('request_id', x.request)
        .eq('buddy_id', b.id)
        .maybeSingle(),
    );
    if (!delivery) {
      const visible = await read(db.rpc('rab_radar_visible', { p_buddy: b.id, p_request: x.request }));
      if (!visible.length) noResource();
    }
    await read(
      db
        .from('rab_proposal_effort')
        .upsert(
          { id: x.id, request_id: x.request, buddy_id: b.id, seconds: x.seconds, outcome: x.outcome },
          { onConflict: 'id', ignoreDuplicates: true },
        ),
    );
    return { saved: true };
  }),
);
router.post(
  '/unwanted-contact',
  endpoint(async ({ db, actor, req }) => {
    const id = uuid.parse(req.body?.id);
    const r =
      (await read(
        db.from('rab_introductions').select('traveler,recipient,state').eq('id', id).maybeSingle(),
      )) ?? noResource();
    if (r.state !== 'introduced' || (r.traveler !== actor && (await provider(db, actor)).id !== r.recipient))
      noResource();
    await read(
      db
        .from('rab_intro_contact_reports')
        .upsert({ intro: id, reporter: actor }, { onConflict: 'intro,reporter', ignoreDuplicates: true }),
    );
    return { saved: true };
  }),
);
async function introductionMessagingAllowed(
  db: Parameters<typeof canMessage>[0],
  traveler: string,
  recipient: string,
) {
  const verdicts = await Promise.all([
    canMessage(db, traveler, recipient),
    canMessage(db, recipient, traveler),
  ]);
  return verdicts.every((v) => v.verdict !== 'denied');
}

router.get(
  '/introductions',
  endpoint(async ({ db, actor }) => {
    const b = await read(db.from('rent_buddy_profiles').select('id').eq('user_id', actor).maybeSingle());
    const rows = await read(
      db
        .from('rab_introductions')
        .select('*')
        .or(`traveler.eq.${actor},sponsor.eq.${actor}${b ? ',recipient.eq.' + b.id : ''}`)
        .order('updated_at', { ascending: false })
        .limit(100),
    );
    const blocked = await fetchBlockedSet(db, actor);
    if (!blocked) throw new Error('resource_unavailable');
    const profiles = rows.length
      ? await read(
          db
            .from('rent_buddy_profiles')
            .select('id,user_id,display_name')
            .in(
              'id',
              rows.map((r: any) => r.recipient).filter(Boolean), // the Buddy may have left
            ),
        )
      : [];
    const visible = await Promise.all(
      rows.map(async (r: any) => {
        const role = r.traveler === actor ? 'traveler' : r.sponsor === actor ? 'sponsor' : 'recipient';
        const target = profiles.find((p: any) => p.id === r.recipient);
        if (
          !target ||
          [target.user_id, r.sponsor, r.traveler].some((id) => blocked.has(id)) ||
          (role === 'recipient' && !['requested', 'introduced'].includes(r.state))
        )
          return null;
        if (role === 'recipient' && r.state === 'requested') {
          const eligible = await read(
            db.rpc('rab_provider_scope', { p_buddy: r.recipient, p_market: r.market, p_service: r.service }),
          );
          if (!eligible || !(await introductionMessagingAllowed(db, r.traveler, target.user_id))) return null;
        }
        return {
          id: r.id,
          role,
          state: r.state,
          market: r.market,
          service: r.service,
          buddyName: target.display_name,
          shared: role === 'sponsor' ? null : r.shared,
          kind: r.kind,
          buddyId: role === 'traveler' && r.state === 'introduced' ? r.recipient : null,
          threadId: role === 'sponsor' ? null : r.thread_id,
        };
      }),
    );
    return visible.filter(Boolean);
  }),
);
router.get(
  '/referral-request',
  endpoint(async ({ db, actor, req }) => {
    const id = uuid.parse(req.query.booking);
    const b =
      (await read(
        db.from('rent_buddy_bookings').select('traveler_id,buddy_id').eq('id', id).maybeSingle(),
      )) ?? noResource();
    const isTraveler = b.traveler_id === actor;
    if (!isTraveler && (await provider(db, actor)).id !== b.buddy_id) noResource();
    return {
      isTraveler,
      scope: await read(
        db
          .from('rab_referral_requests')
          .select('market,service,kind,active')
          .eq('booking_id', id)
          .maybeSingle(),
      ),
    };
  }),
);
router.post(
  '/referral-request',
  endpoint(async ({ db, actor, req }) => {
    const x = z
      .object({
        booking: uuid,
        market: label,
        service: label,
        kind: z.enum(['referral', 'next_city']),
        active: z.boolean(),
      })
      .strict()
      .parse(req.body);
    if (x.active && x.kind === 'next_city') {
      const b =
        (await read(
          db
            .from('rent_buddy_bookings')
            .select('trip_id,city')
            .eq('id', x.booking)
            .eq('traveler_id', actor)
            .eq('status', 'completed')
            .maybeSingle(),
        )) ?? noResource();
      const right = await read(db.rpc('rab_review_right', { p_actor: actor, p_booking: x.booking }));
      if (!right?.length || x.market.toLowerCase() === b.city.toLowerCase())
        throw new Error('completed_outing_required');
      if (b.trip_id) {
        const assignment = await read(
          db.rpc('rab_trial_assign', {
            p_actor: actor,
            p_trip: b.trip_id,
            p_window: x.booking,
            p_experiment: 'introduction',
          }),
        );
        if (assignment) {
          await read(
            db
              .from('rab_intro_trials')
              .upsert(
                { participant: assignment.id, booking_id: x.booking, market: x.market, service: x.service },
                { onConflict: 'participant,booking_id,market,service', ignoreDuplicates: true },
              ),
          );
          if (assignment.arm === 'ordinary') return { discovery: true };
        }
      }
    }
    await read(
      db.rpc('rab_referral_request', {
        p_actor: actor,
        p_booking: x.booking,
        p_market: x.market,
        p_service: x.service,
        p_kind: x.kind,
        p_active: x.active,
      }),
    );
    return { saved: true };
  }),
);
router.get(
  '/colleagues',
  endpoint(async ({ db, actor, req }) => {
    const b = await provider(db, actor);
    const book =
      (await read(
        db
          .from('rent_buddy_bookings')
          .select('id,traveler_id')
          .eq('id', uuid.parse(req.query.booking))
          .eq('buddy_id', b.id)
          .maybeSingle(),
      )) ?? noResource();
    const scope =
      (await read(
        db
          .from('rab_referral_requests')
          .select('market,service')
          .eq('booking_id', book.id)
          .eq('active', true)
          .maybeSingle(),
      )) ?? noResource();
    const { market, service } = scope;
    const rows = await read(
      db
        .from('rent_buddy_profiles')
        .select('id,user_id,display_name')
        .eq('city', market)
        .contains('categories', [service])
        .eq('status', 'active')
        .limit(100),
    );
    const [a, t] = await Promise.all([fetchBlockedSet(db, actor), fetchBlockedSet(db, book.traveler_id)]);
    if (!a || !t) throw new Error('resource_unavailable');
    const open = await ofOpenAccounts<any>(db, actor, rows, 'colleagues'); // nobody is led to a Buddy whose account is closed
    if (!open) throw new Error('accounts_unreadable');
    const scoped = await Promise.all(
      open
        .filter(
          (r: any) =>
            r.display_name?.trim() && r.user_id !== book.traveler_id && r.user_id !== actor && !a.has(r.user_id) && !t.has(r.user_id),
        )
        .map(async (r: any) =>
          (await read(db.rpc('rab_provider_scope', { p_buddy: r.id, p_market: market, p_service: service })))
            ? { id: r.id, name: r.display_name }
            : null,
        ),
    );
    return scoped.filter(Boolean);
  }),
);
router.post(
  '/introductions',
  endpoint(async ({ db, actor, req }) => {
    const x = z
      .object({
        id: uuid,
        action: z.enum(['suggest', 'approve', 'decline', 'accept', 'withdraw']),
        booking: uuid.optional(),
        recipient: uuid.optional(),
        market: label.optional(),
        service: label.optional(),
        shared: introBrief.optional(),
      })
      .strict()
      .parse(req.body);
    if (
      (x.action === 'suggest' && (!x.booking || !x.recipient || !x.market || !x.service)) ||
      (x.action === 'approve' && !x.shared)
    )
      throw new Error('intro_unavailable');
    if (x.action === 'suggest') {
      const target = await read(db.from('rent_buddy_profiles').select('display_name').eq('id', x.recipient).maybeSingle());
      if (!target?.display_name?.trim()) throw new Error('intro_unavailable');
    }
    if (x.action === 'accept' || x.action === 'approve') {
      const i =
        (await read(
          db.from('rab_introductions').select('traveler,recipient').eq('id', x.id).maybeSingle(),
        )) ?? noResource();
      const target = await read(
        db.from('rent_buddy_profiles').select('user_id,display_name').eq('id', i.recipient).single(),
      );
      if (x.action === 'approve' && !target?.display_name?.trim()) throw new Error('intro_unavailable');
      if (actor !== (x.action === 'approve' ? i.traveler : target.user_id)) noResource();
      if (!(await introductionMessagingAllowed(db, i.traveler, target.user_id)))
        throw new Error('intro_unavailable');
    }
    return read(
      db.rpc('rab_intro_action', {
        p_actor: actor,
        p_id: x.id,
        p_booking: x.booking ?? null,
        p_recipient: x.recipient ?? null,
        p_market: x.market ?? null,
        p_service: x.service ?? null,
        p_action: x.action,
        p_shared: x.shared ?? null,
      }),
    );
  }),
);
export default router;
