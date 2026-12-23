-- PROPOSAL for review (chat 08, CX3 follow-up). Not a migration: whoever takes it assigns the number and adds
-- the ledger entry. It has never run against a database; hiddenGemApproximatePoint.test.ts reads it and checks
-- its arithmetic against services/hiddenGems/gemApproximatePoint.ts.
--
-- A gem that is approximate or revealed later, and was submitted without an approximate point, is in no nearby
-- or map result for anybody but its submitter. New and edited gems get the centre of their grid cell from the
-- server; this gives it to the rows that are already stored. Same grid, same rule:
--   * never a protected gem, and never a public one;
--   * a gem that has an approximate point keeps it;
--   * updated_at is not touched: it is the freshness the ranking reads, and nobody edited these gems.
-- approx_geog is a generated column and follows by itself.
--
-- Apply it AFTER the server that derives the point, or an idempotent retry of an old submission is refused
-- as "a different gem". Running it twice changes nothing.
BEGIN;
SET LOCAL lock_timeout = '3s';
UPDATE public.hidden_gems AS gem
SET approx_latitude = cell.lat, approx_longitude = cell.lng
FROM (
  SELECT id, latitude, longitude,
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
        SELECT id, latitude, longitude,
          -- row:begin
          least(8999, greatest(0, floor((latitude + 90) / 0.02::float8))) AS cell_row,
          (longitude + 180) / 360 AS turn
          -- row:end
        FROM public.hidden_gems
        WHERE sensitivity_level IN ('approximate', 'reveal_after_save', 'reveal_after_acceptance')
          AND latitude IS NOT NULL AND longitude IS NOT NULL
          AND approx_latitude IS NULL AND approx_longitude IS NULL
      ) AS stored
    ) AS with_columns
  ) AS with_column
) AS cell
WHERE gem.id = cell.id
  AND gem.latitude = cell.latitude AND gem.longitude = cell.longitude -- a gem edited meanwhile is left to the server
  AND gem.approx_latitude IS NULL AND gem.approx_longitude IS NULL;
COMMIT;
