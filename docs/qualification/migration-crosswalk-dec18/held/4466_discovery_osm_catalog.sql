-- Shared, reconstructible Protomaps POIs. No search text, user IDs or viewer coordinates.
create table public.discovery_osm_catalog (
  tile_key text primary key check (tile_key ~ '^(14|15)/[0-9]{1,5}/[0-9]{1,5}$'),
  build text not null check (build ~ '^[0-9]{8}$'),
  data_date date not null,
  payload text not null check (octet_length(payload) between 1 and 65536),
  refreshed_at timestamptz not null default now()
);
create index discovery_osm_catalog_age on public.discovery_osm_catalog (refreshed_at desc, tile_key);
alter table public.discovery_osm_catalog enable row level security;
revoke all on table public.discovery_osm_catalog from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.discovery_osm_catalog to service_role;
create policy catalog_server_only on public.discovery_osm_catalog
  for all to service_role using (true) with check (true);

create function public.store_discovery_osm_tiles(batch jsonb) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  written integer;
begin
  if jsonb_typeof(batch) is distinct from 'array' or jsonb_array_length(batch) not between 1 and 5 then
    raise exception 'Invalid catalog batch';
  end if;
  -- Serialize short cache writes so concurrent workers respect the same cap.
  perform pg_advisory_xact_lock(4466, 1);
  insert into public.discovery_osm_catalog as old (tile_key, build, data_date, payload)
    select tile_key, build, data_date, payload
    from jsonb_to_recordset(batch) as r(tile_key text, build text, data_date date, payload text)
    on conflict (tile_key) do update
    set build = excluded.build, data_date = excluded.data_date,
        payload = excluded.payload, refreshed_at = now()
    where (excluded.build > old.build and excluded.data_date >= old.data_date)
       or (excluded.build = old.build and excluded.data_date = old.data_date
           and old.refreshed_at < now() - interval '14 days');
  get diagnostics written = row_count;
  delete from public.discovery_osm_catalog where refreshed_at < now() - interval '14 days';
  delete from public.discovery_osm_catalog where tile_key in (
    select tile_key from public.discovery_osm_catalog order by refreshed_at desc, tile_key offset 4096
  );
  return written;
end;
$$;
revoke all on function public.store_discovery_osm_tiles(jsonb) from public, anon, authenticated;
grant execute on function public.store_discovery_osm_tiles(jsonb) to service_role;
