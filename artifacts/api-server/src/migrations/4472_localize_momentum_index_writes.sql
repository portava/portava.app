-- Keep the five-minute Discovery inserts on a small number of B-tree leaves.
-- PostgreSQL 17 lacks uuidv7(). RFC 9562 §5.7: 12 hex digits of Unix ms,
-- version 7, then the remaining 19 digits of a fresh v4 UUID, preserving its
-- variant and 74 random bits. These are internal snapshot IDs. The natural
-- keys, computed_at, conflict handling, historical IDs and RLS are unchanged.
-- Rollback: restore gen_random_uuid() as both defaults. No row rewrite needed.
SET LOCAL lock_timeout = '350ms';
SET LOCAL statement_timeout = '3s';

ALTER TABLE public.place_momentum ALTER COLUMN id SET DEFAULT (
    lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0')
    || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14)
  )::uuid;

ALTER TABLE public.area_momentum ALTER COLUMN id SET DEFAULT (
    lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0')
    || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14)
  )::uuid;
