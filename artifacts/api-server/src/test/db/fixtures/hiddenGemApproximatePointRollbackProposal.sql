-- PROPOSAL for review. Takes back hiddenGemApproximatePointProposal.sql: a gem whose approximate point is the
-- centre of its own grid cell loses it. It has never run against a database.
--
-- The point does not say who derived it, so this also clears the ones the server derived since. Nothing is lost:
-- the point is computed from the exact one, and comes back with the next edit of the gem or with the proposal.
-- What the proposal replaced does not come back: a point that was sent, half missing or the exact one. Bringing
-- the exact one back would show everybody the place. The gems emptied here are then again in no nearby or map
-- result for anybody but their submitter. A gem without an exact point keeps its approximate one, because it
-- could not be computed again.
BEGIN;
SET LOCAL lock_timeout = '3s';
UPDATE public.hidden_gems AS gem
SET approx_latitude = NULL, approx_longitude = NULL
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
          AND approx_latitude IS NOT NULL AND approx_longitude IS NOT NULL
      ) AS stored
    ) AS with_columns
  ) AS with_column
) AS cell
WHERE gem.id = cell.id
  AND gem.latitude = cell.latitude AND gem.longitude = cell.longitude
  AND gem.approx_latitude = cell.lat AND gem.approx_longitude = cell.lng;
COMMIT;
