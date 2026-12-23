-- PROPOSAL for review. Not a migration: whoever takes it assigns the number and adds
-- the ledger entry. It has never run against a database; hiddenGemApproximatePoint.test.ts reads it and checks
-- its arithmetic and its choice of rows against services/hiddenGems/gemApproximatePoint.ts.
--
-- A gem that is approximate or revealed later, and was submitted without an approximate point, is in no nearby
-- or map result for anybody but its submitter. New and edited gems get the centre of their grid cell from the
-- server; this gives it to the rows that are already stored. Same grid, and exactly the rows the server's rule
-- (approximatePointToStore) would change:
--   * never a protected gem, and never a public one;
--   * a gem with an exact point, whose approximate point is anything but the centre of that point's cell: it is
--     missing, half missing, the exact point itself, the centre of an earlier cell, or a point that was sent.
--     A sent point can lie a metre from the place, so it is not kept;
--   * a gem with only an approximate point: that one is put on the grid too, and a half one is emptied.
-- The app never sent an approximate point, so few rows should have one that was sent. Count them first, as they
-- cannot be brought back.
-- updated_at is not touched: it is the freshness the ranking reads, and nobody edited these gems.
-- approx_geog is a generated column and follows by itself.
--
-- Apply it AFTER the server that derives the point, or an idempotent retry of an old submission is refused
-- as "a different gem". Running it twice changes nothing.
BEGIN;
SET LOCAL lock_timeout = '3s';
WITH cells AS (
  SELECT id,
    -- centre:begin
    round(((cell_row + 0.5) * 0.02::float8 - 90)::numeric, 5)::float8 AS lat,
    round(((cell_column + 0.5) * 360 / cell_columns - 180)::numeric, 5)::float8 AS lng
    -- centre:end
  FROM (
    SELECT *,
      -- column:begin
      least(cell_columns - 1, floor((turn - floor(turn)) * cell_columns)) AS cell_column
      -- column:end
    FROM (
      SELECT *,
        -- columns:begin
        greatest(1, floor((360 / 0.02::float8) * cos(least(90, greatest(abs((cell_row - 1) * 0.02::float8 - 90), abs((cell_row + 2) * 0.02::float8 - 90))) * pi() / 180))) AS cell_columns
        -- columns:end
      FROM (
        SELECT source.id,
          -- row:begin
          least(8999, greatest(0, floor((points.latitude + 90) / 0.02::float8))) AS cell_row,
          (points.longitude + 180) / 360 AS turn
          -- row:end
        FROM public.hidden_gems AS source
        CROSS JOIN LATERAL (
          -- The exact point, or the approximate one of a gem that has no whole exact one.
          SELECT
            -- base:begin
            CASE WHEN source.latitude IS NOT NULL AND source.longitude IS NOT NULL THEN source.latitude ELSE source.approx_latitude END AS latitude,
            CASE WHEN source.latitude IS NOT NULL AND source.longitude IS NOT NULL THEN source.longitude ELSE source.approx_longitude END AS longitude
            -- base:end
        ) AS points
        WHERE points.latitude IS NOT NULL AND points.longitude IS NOT NULL -- greatest() would read a missing one as 0
      ) AS with_row
    ) AS with_columns
  ) AS with_column
)
UPDATE public.hidden_gems AS gem
SET approx_latitude = cell.lat, approx_longitude = cell.lng
FROM public.hidden_gems AS stored
LEFT JOIN cells AS cell ON cell.id = stored.id
WHERE gem.id = stored.id
  AND gem.sensitivity_level IN ('approximate', 'reveal_after_save', 'reveal_after_acceptance')
  -- a gem edited meanwhile is left to the server
  AND (gem.latitude, gem.longitude, gem.approx_latitude, gem.approx_longitude)
    IS NOT DISTINCT FROM (stored.latitude, stored.longitude, stored.approx_latitude, stored.approx_longitude)
  AND (
    -- needed:begin
    gem.approx_latitude IS DISTINCT FROM cell.lat OR gem.approx_longitude IS DISTINCT FROM cell.lng
    -- needed:end
  );
COMMIT;
