import { normalizeText } from '../web/expression-index.js';
import { highlightedExpressions, AUDIBLE_SOURCES_SQL } from './text.js';
import { RequestError } from './net.js';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HEATMAP_DAYS = 84; // 12 weeks
const MAX_LISTENED_SEC = 24 * 60 * 60;
export const ANNUAL_GOAL_SECONDS = 150 * 3600;

export function jstDateKey(timestampMs) {
  return new Date(timestampMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDateKey(dateKey, deltaDays) {
  const utc = Date.parse(dateKey + 'T00:00:00Z');
  return new Date(utc + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

export function activityLevel(seconds) {
  if (seconds <= 0) return 0;
  if (seconds < 300) return 1;
  if (seconds < 900) return 2;
  if (seconds < 1800) return 3;
  return 4;
}

export function parsePlayPayload(body) {
  if (body == null) return { listenedSec: null, completed: true };
  if (typeof body !== 'object' || Array.isArray(body))
    throw new RequestError('再生記録の形式が正しくありません。', 400);
  const completed =
    body.completed === undefined ? true : Boolean(body.completed);
  if (body.completed !== undefined && typeof body.completed !== 'boolean')
    throw new RequestError('再生完了フラグが正しくありません。', 400);
  let listenedSec = null;
  if (body.listened_sec !== undefined && body.listened_sec !== null) {
    if (
      typeof body.listened_sec !== 'number' ||
      !Number.isFinite(body.listened_sec) ||
      body.listened_sec < 0 ||
      body.listened_sec > MAX_LISTENED_SEC
    ) {
      throw new RequestError('聴取秒数が正しくありません。', 400);
    }
    listenedSec = Math.round(body.listened_sec);
  }
  return { listenedSec, completed };
}

export async function recordListening(db, id, body = {}, now = Date.now()) {
  const { listenedSec, completed } = parsePlayPayload(body);
  const episode = await db
    .prepare('SELECT id, duration, play_count FROM episodes WHERE id=?')
    .bind(id)
    .first();
  if (!episode) throw new RequestError('エピソードが見つかりません。', 404);

  const effectiveSec =
    listenedSec !== null
      ? listenedSec
      : completed && Number.isFinite(episode.duration) && episode.duration > 0
        ? Math.min(Math.round(episode.duration), MAX_LISTENED_SEC)
        : 0;

  if (completed) {
    const statements = [
      db
        .prepare('UPDATE episodes SET play_count = play_count + 1 WHERE id=?')
        .bind(id),
      db
        .prepare(
          'INSERT INTO plays(episode_id, played_at, listened_sec, completed) VALUES(?,?,?,1)',
        )
        .bind(id, now, effectiveSec),
    ];
    await db.batch(statements);
    const updated = await db
      .prepare('SELECT play_count FROM episodes WHERE id=?')
      .bind(id)
      .first();
    return { play_count: Number(updated?.play_count || 0) };
  }

  if (effectiveSec > 0) {
    await db
      .prepare(
        'INSERT INTO plays(episode_id, played_at, listened_sec, completed) VALUES(?,?,?,0)',
      )
      .bind(id, now, effectiveSec)
      .run();
  }
  return { play_count: Number(episode.play_count || 0) };
}

async function countUniqueExpressions(db) {
  const { results } = await db
    .prepare(
      `SELECT p.primer->'$.vocabulary' AS vocabulary,
        ${AUDIBLE_SOURCES_SQL} AS sources
      FROM episodes p
      WHERE p.status='ready' AND p.primer IS NOT NULL`,
    )
    .all();
  const terms = new Set();
  for (const row of results) {
    for (const item of highlightedExpressions(row.vocabulary, row.sources)) {
      const key = normalizeText(item.term);
      if (key) terms.add(key);
    }
  }
  return terms.size;
}

export async function progressSummary(db, now = Date.now()) {
  const today = jstDateKey(now);
  const startKey = shiftDateKey(today, -(HEATMAP_DAYS - 1));
  const weekStartKey = shiftDateKey(today, -6);

  const [
    { results: playRows },
    totalsRow,
    baselineRow,
    expressionCount,
  ] = await Promise.all([
    db
      .prepare('SELECT played_at, listened_sec FROM plays WHERE listened_sec > 0')
      .all(),
    db
      .prepare(
        'SELECT COALESCE(SUM(play_count), 0) AS total_plays FROM episodes',
      )
      .first(),
    db
      .prepare(
        `SELECT COALESCE(SUM(
           MAX(0, e.play_count - COALESCE(p.completed_count, 0)) * COALESCE(e.duration, 0)
         ), 0) AS legacy_seconds
         FROM episodes e
         LEFT JOIN (
           SELECT episode_id, SUM(completed) AS completed_count
           FROM plays
           GROUP BY episode_id
         ) p ON p.episode_id = e.id
         WHERE e.play_count > 0`,
      )
      .first(),
    countUniqueExpressions(db),
  ]);

  const byDay = new Map();
  let loggedTotalSeconds = 0;
  for (const row of playRows) {
    const sec = Math.max(0, Number(row.listened_sec || 0));
    if (sec <= 0) continue;
    loggedTotalSeconds += sec;
    const key = jstDateKey(Number(row.played_at));
    byDay.set(key, (byDay.get(key) || 0) + sec);
  }

  const totalSeconds =
    loggedTotalSeconds + Math.max(0, Number(baselineRow?.legacy_seconds || 0));

  const days = [];
  let weekSeconds = 0;
  for (let i = 0; i < HEATMAP_DAYS; i++) {
    const date = shiftDateKey(startKey, i);
    const sec = byDay.get(date) || 0;
    if (date >= weekStartKey && date <= today) weekSeconds += sec;
    days.push({ date, seconds: sec, level: activityLevel(sec) });
  }
  const todaySeconds = byDay.get(today) || 0;

  let streakDays = 0;
  let cursor = todaySeconds > 0 ? today : shiftDateKey(today, -1);
  while ((byDay.get(cursor) || 0) > 0) {
    streakDays += 1;
    cursor = shiftDateKey(cursor, -1);
  }

  return {
    today,
    total_seconds: totalSeconds,
    today_seconds: todaySeconds,
    week_seconds: weekSeconds,
    total_plays: Number(totalsRow?.total_plays || 0),
    streak_days: streakDays,
    expression_count: expressionCount,
    annual_goal_seconds: ANNUAL_GOAL_SECONDS,
    days,
  };
}
