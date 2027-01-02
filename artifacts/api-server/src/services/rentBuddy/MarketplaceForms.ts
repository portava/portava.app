import { z } from 'zod';

export const label = z.string().trim().min(1).max(180);
const details = z.string().trim().max(600);
const lines = z.array(label).max(30);
const positive = z.number().int().positive();
export const studioContent = z
  .object({
    title: label,
    audience: label,
    market: label,
    service: label,
    hours: z.number().positive().max(24),
    feeMinor: positive.max(10000000),
    capacity: positive.max(100),
    itinerary: lines.min(1),
    meeting: label,
    includes: lines,
    excludes: lines,
    addons: lines,
    transport: label,
    accessibility: label,
    fallback: label,
  })
  .strict();
export const clockZone = z
  .string()
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const radarPrefs = z
  .object({
    enabled: z.boolean(),
    notify: z.boolean(),
    radiusKm: positive.max(100),
    zone: clockZone,
    opens: clockTime,
    closes: clockTime,
    services: lines,
    dailyLimit: z.number().int().min(0).max(10),
  })
  .strict();
export const gapBrief = z
  .object({
    city: label,
    service: label,
    startArea: label,
    finishArea: label,
    goal: label,
    budgetMinor: positive.max(10000000),
    language: details,
    transport: label,
    accessibility: details,
    party: positive.max(100),
    minutes: positive.max(1440),
    zone: clockZone,
    areaLat: z
      .number()
      .min(-90)
      .max(90)
      .refine((x) => Math.abs(x * 10 - Math.round(x * 10)) < 1e-7),
    areaLng: z
      .number()
      .min(-180)
      .max(180)
      .refine((x) => Math.abs(x * 10 - Math.round(x * 10)) < 1e-7),
  })
  .strict();
export const gapPlan = z
  .object({
    finishArea: label,
    expensesMinor: z.number().int().min(0).max(10000000),
    fallback: label,
    stops: z
      .array(z.object({ area: label, minutes: positive.max(1440), required: z.boolean() }).strict())
      .min(1)
      .max(20),
  })
  .strict();
export const introBrief = z.object({ name: label, goal: label, language: details }).strict();
