import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { database } from './db.js';
import { syncFeed, showPage } from '../worker/library.js';
import {
  recordListening,
  progressSummary,
  jstDateKey,
  activityLevel,
  ANNUAL_GOAL_SECONDS,
} from '../worker/progress.js';
import { api } from '../worker/api.js';

const feed = 'https://example.org/feed.rss';

async function seedShow(db) {
  const { id } = await syncFeed(
    db,
    feed,
    async () =>
      new Response(
        '<rss><channel><title>6 Minute English</title>' +
          '<item><guid>ep1</guid><title>First</title><itunes:duration>6:00</itunes:duration><enclosure url="https://example.org/1.mp3"/></item>' +
          '<item><guid>ep2</guid><title>Second</title><itunes:duration>10:00</itunes:duration><enclosure url="https://example.org/2.mp3"/></item>' +
          '</channel></rss>',
      ),
  );
  const { episodes } = await showPage(db, id);
  return episodes;
}

test('jstDateKey shifts UTC timestamps to JST (+09:00)', () => {
  // 2026-12-09 15:30:00 UTC === 2026-12-10 00:30:00 JST
  assert.equal(jstDateKey(Date.parse('2026-12-09T15:30:00Z')), '2026-12-10');
  // 2026-12-09 14:59:59 UTC === 2026-12-09 23:59:59 JST
  assert.equal(jstDateKey(Date.parse('2026-12-09T14:59:59Z')), '2026-12-09');
});

test('activityLevel categorizes daily seconds into 5 levels', () => {
  assert.equal(activityLevel(0), 0);
  assert.equal(activityLevel(60), 1);
  assert.equal(activityLevel(300), 2);
  assert.equal(activityLevel(900), 3);
  assert.equal(activityLevel(1800), 4);
});

test('recordListening records partial pauses and completions accurately and merges legacy play_count baseline', async () => {
  const db = database();
  const [ep1, ep2] = await seedShow(db);

  // Simulate legacy play_count recorded before the plays table existed (2 plays * 600s = 1200s).
  await db
    .prepare('UPDATE episodes SET play_count = 2 WHERE id = ?')
    .bind(ep2.id)
    .run();

  const day1 = Date.parse('2026-12-08T00:10:00Z'); // 2026-12-08 09:10 JST
  const day2 = Date.parse('2026-12-09T23:00:00Z'); // 2026-12-10 08:00 JST (morning commute)

  // Partial pause: logs seconds without incrementing play_count.
  assert.deepEqual(
    await recordListening(db, ep1.id, { listened_sec: 180, completed: false }, day1),
    { play_count: 0 },
  );
  // Completion: increments play_count and logs seconds.
  assert.deepEqual(
    await recordListening(db, ep1.id, { listened_sec: 360, completed: true }, day2),
    { play_count: 1 },
  );
  // Legacy episode completed once more: baseline should remain 2 * 600s (not double-counted).
  assert.deepEqual(
    await recordListening(db, ep2.id, { listened_sec: 550, completed: true }, day2),
    { play_count: 3 },
  );

  const summary = await progressSummary(db, day2);
  assert.equal(summary.today, '2026-12-10');
  assert.equal(summary.today_seconds, 360 + 550);
  assert.equal(summary.week_seconds, 180 + 360 + 550);
  assert.equal(summary.total_seconds, 180 + 360 + 550 + 1200);
  assert.equal(summary.total_plays, 4);
  assert.equal(summary.annual_goal_seconds, ANNUAL_GOAL_SECONDS);
  assert.equal(summary.days.length, 364);
  assert.equal(summary.days.at(-1).date, '2026-12-10');
  assert.equal(summary.days.at(-1).seconds, 910);
  assert.equal(summary.days.at(-1).level, 3);
  // Gap on 2026-12-09 means streak is 1 day (today only).
  assert.equal(summary.streak_days, 1);

  // Explicit listened_sec: 0 on completion does not fall back to episode.duration (avoids double-counting after a partial flush).
  assert.deepEqual(
    await recordListening(db, ep1.id, { listened_sec: 0, completed: true }, day2),
    { play_count: 2 },
  );
  const afterZero = await progressSummary(db, day2);
  assert.equal(afterZero.total_seconds, summary.total_seconds);
  assert.equal(afterZero.total_plays, 5);

  // Add a listen on 2026-12-09 JST -> streak becomes 3 days.
  const mid = Date.parse('2026-12-09T03:00:00Z'); // 2026-12-09 12:00 JST
  await recordListening(db, ep1.id, { listened_sec: 120, completed: false }, mid);
  const continuous = await progressSummary(db, day2);
  assert.equal(continuous.streak_days, 3);
});

test('progressSummary keeps streak alive when yesterday was active even if today is still 0', async () => {
  const db = database();
  const [ep1] = await seedShow(db);
  const yesterday = Date.parse('2026-12-09T01:00:00Z');
  const today = Date.parse('2026-12-10T01:00:00Z');
  await recordListening(db, ep1.id, { listened_sec: 360, completed: true }, yesterday);
  const summary = await progressSummary(db, today);
  assert.equal(summary.today_seconds, 0);
  assert.equal(summary.streak_days, 1);
});

test('progressSummary counts unique audible expressions across ready primers', async () => {
  const db = database();
  const [ep1, ep2] = await seedShow(db);
  const segments = JSON.stringify([
    { start: 10, text: 'We should take it for granted.' },
    { start: 20, text: 'In the long run, it helps.' },
  ]);
  const primer1 = JSON.stringify({
    vocabulary: [
      {
        term: 'take it for granted',
        meaning_ja: '当然と思う',
        example_en: 'take it for granted',
        start_sec: 10,
      },
      {
        term: 'in the long run',
        meaning_ja: '長い目で見れば',
        example_en: 'In the long run, it helps.',
        start_sec: 20,
      },
    ],
  });
  const primer2 = JSON.stringify({
    vocabulary: [
      {
        term: 'Take it for granted',
        meaning_ja: '当たり前と思う',
        example_en: 'We should take it for granted.',
        start_sec: 10,
      },
    ],
  });
  await db
    .prepare("UPDATE episodes SET status='ready', primer=?, segments=? WHERE id=?")
    .bind(primer1, segments, ep1.id)
    .run();
  await db
    .prepare("UPDATE episodes SET status='ready', primer=?, segments=? WHERE id=?")
    .bind(primer2, segments, ep2.id)
    .run();

  const summary = await progressSummary(db);
  assert.equal(summary.expression_count, 2);
});

test('api routes GET /api/progress and rejects invalid played payloads', async () => {
  const db = database();
  const [ep1] = await seedShow(db);

  const progress = await api(
    new Request('https://primer.example/api/progress', { method: 'GET' }),
    { DB: db },
  );
  assert.equal(progress.total_seconds, 0);
  assert.equal(progress.days.length, 364);

  const playedUrl = `https://primer.example/api/episodes/${ep1.id}/played`;
  const headers = {
    origin: 'https://primer.example',
    'content-type': 'application/json',
  };

  await assert.rejects(
    () =>
      api(
        new Request(playedUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ listened_sec: -10 }),
        }),
        { DB: db },
      ),
    { status: 400 },
  );
  await assert.rejects(
    () =>
      api(
        new Request(playedUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ completed: 'yes' }),
        }),
        { DB: db },
      ),
    { status: 400 },
  );
  await assert.rejects(
    () =>
      api(
        new Request(playedUrl, {
          method: 'POST',
          headers,
          body: '{broken',
        }),
        { DB: db },
      ),
    { status: 400 },
  );

  // Update annual goal and verify persistence and bounds validation.
  const goalUrl = 'https://primer.example/api/progress/goal';
  assert.deepEqual(
    await api(
      new Request(goalUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ hours: 100 }),
      }),
      { DB: db },
    ),
    { annual_goal_seconds: 100 * 3600 },
  );
  const updatedProgress = await api(
    new Request('https://primer.example/api/progress', { method: 'GET' }),
    { DB: db },
  );
  assert.equal(updatedProgress.annual_goal_seconds, 100 * 3600);

  await assert.rejects(
    () =>
      api(
        new Request(goalUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ hours: 0 }),
        }),
        { DB: db },
      ),
    { status: 400 },
  );
  await assert.rejects(
    () =>
      api(
        new Request(goalUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ hours: 9999 }),
        }),
        { DB: db },
      ),
    { status: 400 },
  );
  await assert.rejects(
    () =>
      api(
        new Request(goalUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ hours: '100' }),
        }),
        { DB: db },
      ),
    { status: 400 },
  );
});

test('migration 0005 backfills play_count and plays.completed idempotently without inflating total_seconds', async () => {
  const db = database();
  const [ep1, ep2] = await seedShow(db);
  // ep1 duration is 360s (80% = 288s); ep2 has legacy play_count = 3 with no plays rows.
  await db
    .prepare('UPDATE episodes SET play_count = 3 WHERE id = ?')
    .bind(ep2.id)
    .run();

  const base = Date.parse('2026-12-10T01:00:00Z');
  // Existing 2 completions + uncounted partial listens:
  // 1) 300s (completed=0 -> should become 1; followed by 300s+ before next completed=1)
  // 2) 150s (0) + 150s (0) = 300s >= 288s (second row -> should become 1)
  // 3) 100s (0) + 260s (completed=1 -> already counted)
  // 4) Legacy pause past 80% then finish: 300s (0) + 60s (completed=1) -> must NOT double-count!
  // 5) 200s (0 -> below 288s, stays 0)
  const rows = [
    [300, 0],
    [150, 0],
    [150, 0],
    [100, 0],
    [260, 1],
    [300, 0],
    [60, 1],
    [200, 0],
  ];
  for (let i = 0; i < rows.length; i++) {
    const [sec, completed] = rows[i];
    await db
      .prepare(
        'INSERT INTO plays(episode_id, played_at, listened_sec, completed) VALUES(?,?,?,?)',
      )
      .bind(ep1.id, base + i * 60_000, sec, completed)
      .run();
  }
  await db
    .prepare('UPDATE episodes SET play_count = 2 WHERE id = ?')
    .bind(ep1.id)
    .run();

  const beforeSummary = await progressSummary(db, base + 600_000);
  assert.equal(beforeSummary.total_plays, 5); // 2 + 3
  const expectedTotalSeconds = 300 + 150 + 150 + 100 + 260 + 300 + 60 + 200 + 3 * 600;
  assert.equal(beforeSummary.total_seconds, expectedTotalSeconds);

  const migrationSql = readFileSync(
    new URL('../migrations/0005_backfill_play_count.sql', import.meta.url),
    'utf8',
  );
  const statements = migrationSql
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  // Run migration twice to verify idempotency.
  for (let run = 0; run < 2; run++) {
    for (const sql of statements) {
      await db.prepare(sql).run();
    }
  }

  const ep1After = await db
    .prepare('SELECT play_count FROM episodes WHERE id = ?')
    .bind(ep1.id)
    .first();
  const ep2After = await db
    .prepare('SELECT play_count FROM episodes WHERE id = ?')
    .bind(ep2.id)
    .first();
  const completedCount = await db
    .prepare('SELECT SUM(completed) AS c FROM plays WHERE episode_id = ?')
    .bind(ep1.id)
    .first();

  assert.equal(ep1After.play_count, 4); // 2 existing + 2 backfilled (300s+60s not double-counted)
  assert.equal(completedCount.c, 4);
  assert.equal(ep2After.play_count, 3); // untouched legacy episode

  const afterSummary = await progressSummary(db, base + 600_000);
  assert.equal(afterSummary.total_plays, 7); // 4 + 3
  assert.equal(afterSummary.total_seconds, expectedTotalSeconds); // no double-counting
});

test('recordListening deduplicates retried completion and partial reports by event_id', async () => {
  const db = database();
  const [ep1] = await seedShow(db);
  const now = Date.parse('2026-12-12T08:00:00Z');

  // Same event_id retried after keepalive pagehide must only count once.
  assert.deepEqual(
    await recordListening(
      db,
      ep1.id,
      { listened_sec: 288, completed: true, event_id: 'evt-complete-1' },
      now,
    ),
    { play_count: 1 },
  );
  assert.deepEqual(
    await recordListening(
      db,
      ep1.id,
      { listened_sec: 288, completed: true, event_id: 'evt-complete-1' },
      now + 5000,
    ),
    { play_count: 1 },
  );

  // Same event_id for partial must only add seconds once.
  assert.deepEqual(
    await recordListening(
      db,
      ep1.id,
      { listened_sec: 60, completed: false, event_id: 'evt-partial-1' },
      now + 10_000,
    ),
    { play_count: 1 },
  );
  assert.deepEqual(
    await recordListening(
      db,
      ep1.id,
      { listened_sec: 60, completed: false, event_id: 'evt-partial-1' },
      now + 15_000,
    ),
    { play_count: 1 },
  );

  const summary = await progressSummary(db, now + 20_000);
  assert.equal(summary.total_plays, 1);
  assert.equal(summary.total_seconds, 288 + 60);

  // Invalid event_id values are rejected with 400.
  const playedUrl = `https://primer.example/api/episodes/${ep1.id}/played`;
  const headers = {
    origin: 'https://primer.example',
    'content-type': 'application/json',
  };
  for (const bad of ['', 123, 'x'.repeat(129)]) {
    await assert.rejects(
      () =>
        api(
          new Request(playedUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ listened_sec: 30, completed: false, event_id: bad }),
          }),
          { DB: db },
        ),
      { status: 400 },
    );
  }
});
