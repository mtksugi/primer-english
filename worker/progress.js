import { normalizeText } from '../web/expression-index.js';
import { highlightedExpressions, AUDIBLE_SOURCES_SQL } from './text.js';
import { RequestError } from './net.js';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HEATMAP_DAYS = 364; // 52 weeks
const MAX_LISTENED_SEC = 24 * 60 * 60;
const MAX_EVENT_ID_LEN = 128;
const GOAL_SETTING_KEY = 'annual_goal_hours';
export const DEFAULT_ANNUAL_GOAL_HOURS = 150;
export const ANNUAL_GOAL_SECONDS = DEFAULT_ANNUAL_GOAL_HOURS * 3600;
const MIN_GOAL_HOURS = 1;
const MAX_GOAL_HOURS = 2000;

export async function updateAnnualGoal(db, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new RequestError('年間目標の形式が正しくありません。', 400);
  const hours = body.hours;
  if (
    typeof hours !== 'number' ||
    !Number.isInteger(hours) ||
    hours < MIN_GOAL_HOURS ||
    hours > MAX_GOAL_HOURS
  ) {
    throw new RequestError(
      `年間目標は${MIN_GOAL_HOURS}〜${MAX_GOAL_HOURS}時間の整数で指定してください。`,
      400,
    );
  }
  await db
    .prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    .bind(GOAL_SETTING_KEY, String(hours))
    .run();
  return { annual_goal_seconds: hours * 3600 };
}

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
  if (body == null) return { listenedSec: null, completed: true, eventId: null };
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
  let eventId = null;
  if (body.event_id !== undefined && body.event_id !== null) {
    if (
      typeof body.event_id !== 'string' ||
      body.event_id.length === 0 ||
      body.event_id.length > MAX_EVENT_ID_LEN
    ) {
      throw new RequestError('イベントIDの形式が正しくありません。', 400);
    }
    eventId = body.event_id;
  }
  return { listenedSec, completed, eventId };
}

export async function recordListening(db, id, body = {}, now = Date.now()) {
  const { listenedSec, completed, eventId } = parsePlayPayload(body);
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
    await db.batch([
      db
        .prepare(
          'UPDATE episodes SET play_count = play_count + 1 WHERE id=? AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM plays WHERE event_id=?))',
        )
        .bind(id, eventId, eventId),
      db
        .prepare(
          'INSERT OR IGNORE INTO plays(episode_id, played_at, listened_sec, completed, event_id) VALUES(?,?,?,1,?)',
        )
        .bind(id, now, effectiveSec, eventId),
    ]);
    const updated = await db
      .prepare('SELECT play_count FROM episodes WHERE id=?')
      .bind(id)
      .first();
    return { play_count: Number(updated?.play_count || 0) };
  }

  if (effectiveSec > 0) {
    await db
      .prepare(
        'INSERT OR IGNORE INTO plays(episode_id, played_at, listened_sec, completed, event_id) VALUES(?,?,?,0,?)',
      )
      .bind(id, now, effectiveSec, eventId)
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
    goalRow,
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
    db
      .prepare('SELECT value FROM settings WHERE key=?')
      .bind(GOAL_SETTING_KEY)
      .first(),
    countUniqueExpressions(db),
  ]);
  const savedGoalHours = Number(goalRow?.value);
  const annualGoalHours =
    Number.isInteger(savedGoalHours) &&
    savedGoalHours >= MIN_GOAL_HOURS &&
    savedGoalHours <= MAX_GOAL_HOURS
      ? savedGoalHours
      : DEFAULT_ANNUAL_GOAL_HOURS;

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
    annual_goal_seconds: annualGoalHours * 3600,
    days,
  };
}
