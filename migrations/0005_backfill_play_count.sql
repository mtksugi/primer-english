-- Backfill play_count and plays.completed for episodes where cumulative
-- partial listening reached 80% of episode duration before the new tracking rule.
-- Keep episodes.play_count and SUM(plays.completed) in sync so legacy_seconds
-- in progressSummary never double-counts listening time.
--
-- Guard against double-counting legacy sessions that paused past 80% (completed=0)
-- and then finished to ended (completed=1): within a block ending at an existing
-- completed=1 row, only promote a preceding completed=0 row when the remaining
-- rows in that block still contain at least 50% of episode duration (the legacy
-- completion minimum) to account for the existing completed=1 row.
-- Note: plays.completed is 0/1, so a single legacy row can backfill at most 1 play.

DROP TABLE IF EXISTS _backfill_targets;
CREATE TABLE _backfill_targets AS
WITH RECURSIVE base AS (
  SELECT
    p.id,
    p.episode_id,
    p.listened_sec,
    p.completed,
    e.duration * 0.8 AS threshold,
    e.duration * 0.5 AS half_duration,
    ROW_NUMBER() OVER (
      PARTITION BY p.episode_id
      ORDER BY p.played_at ASC, p.id ASC
    ) AS rn,
    COALESCE(
      SUM(p.completed) OVER (
        PARTITION BY p.episode_id
        ORDER BY p.played_at ASC, p.id ASC
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ),
      0
    ) AS block_id
  FROM plays p
  JOIN episodes e ON e.id = p.episode_id
  WHERE e.duration > 0
),
ordered AS (
  SELECT
    id,
    episode_id,
    listened_sec,
    completed,
    threshold,
    half_duration,
    rn,
    MAX(completed) OVER (PARTITION BY episode_id, block_id) AS block_has_completed,
    COALESCE(
      SUM(listened_sec) OVER (
        PARTITION BY episode_id, block_id
        ORDER BY rn ASC
        ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING
      ),
      0
    ) AS rem_after
  FROM base
),
walk AS (
  SELECT
    id,
    episode_id,
    rn,
    threshold,
    half_duration,
    CASE
      WHEN completed = 1 THEN 0
      WHEN listened_sec >= threshold
       AND (block_has_completed = 0 OR rem_after >= half_duration) THEN 0
      ELSE listened_sec
    END AS acc,
    CASE
      WHEN completed = 0
       AND listened_sec >= threshold
       AND (block_has_completed = 0 OR rem_after >= half_duration) THEN 1
      ELSE 0
    END AS newly_completed
  FROM ordered
  WHERE rn = 1
  UNION ALL
  SELECT
    o.id,
    o.episode_id,
    o.rn,
    o.threshold,
    o.half_duration,
    CASE
      WHEN o.completed = 1 THEN 0
      WHEN w.acc + o.listened_sec >= o.threshold
       AND (o.block_has_completed = 0 OR o.rem_after >= o.half_duration) THEN 0
      ELSE w.acc + o.listened_sec
    END AS acc,
    CASE
      WHEN o.completed = 0
       AND w.acc + o.listened_sec >= o.threshold
       AND (o.block_has_completed = 0 OR o.rem_after >= o.half_duration) THEN 1
      ELSE 0
    END AS newly_completed
  FROM walk w
  JOIN ordered o
    ON o.episode_id = w.episode_id
   AND o.rn = w.rn + 1
)
SELECT id, episode_id
FROM walk
WHERE newly_completed = 1;

UPDATE episodes
SET play_count = play_count + (
  SELECT COUNT(*) FROM _backfill_targets t WHERE t.episode_id = episodes.id
)
WHERE id IN (SELECT DISTINCT episode_id FROM _backfill_targets);

UPDATE plays
SET completed = 1
WHERE id IN (SELECT id FROM _backfill_targets);

DROP TABLE _backfill_targets;
