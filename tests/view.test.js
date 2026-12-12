import test from 'node:test';
import assert from 'node:assert/strict';
import { clock, formatDelta, formatDuration, meta } from '../web/view.js';

const jaDate = (iso) => new Date(iso).toLocaleDateString('ja-JP');

test('meta formats published date with 配信 and duration in Japanese units', () => {
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 1104 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 18分',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 402 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 6分',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 3600 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 1時間',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 3930 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 1時間5分',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 45 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 45秒',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 0.4 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 1秒',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 59.6 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信 · 1分',
  );
});

test('meta omits missing or invalid published date and duration cleanly', () => {
  assert.equal(meta({ published: null, duration: 402 }), '6分');
  assert.equal(meta({ published: 'not-a-date', duration: 402 }), '6分');
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: null }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: 0 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: -10 }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: Number.NaN }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信',
  );
  assert.equal(
    meta({ published: '2026-11-20T12:00:00Z', duration: Number.POSITIVE_INFINITY }),
    jaDate('2026-11-20T12:00:00Z') + ' 配信',
  );
  assert.equal(meta({ published: null, duration: null }), '');
  assert.equal(meta({}), '');
  assert.equal(meta(null), '');
});

test('clock keeps colon format for player and timestamps, and formatDuration/formatDelta work', () => {
  assert.equal(clock(402), '6:42');
  assert.equal(clock(3662), '1:01:02');
  assert.equal(clock(Number.NaN), '–');
  assert.equal(formatDuration(0), '0分');
  assert.equal(formatDuration(3600), '1時間');
  assert.equal(formatDuration(3900), '1時間5分');
  assert.equal(formatDelta(45), '45秒');
  assert.equal(formatDelta(60), '1分');
});
