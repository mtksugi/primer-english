import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from './db.js';
import { parseTranscript, mp3Frames } from '../worker/transcript.js';
import { materialize } from '../worker/primer.js';
import { startPreparation } from '../worker/jobs.js';

test('timed sources: VTT cue, SRT comma, JSON transcript and Lex official segment', () => {
  const expected = { start: 1, end: 3, text: 'some words' };
  for (const raw of [
    'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nsome words',
    '1\n00:00:01,000 --> 00:00:03,000\nsome words',
    '{"segments":[{"startTime":1,"endTime":3,"body":"some words"}]}',
    '<div class="ts-segment"><span class="ts-timestamp"><a>(00:00:01)</a></span><span class="ts-text">some words</span></div>',
  ])
    assert.deepEqual(parseTranscript(raw, 3), [expected]);
});
test('MP3 partial trailing frames are picked up by the next range', () => {
  const data = new Uint8Array(417 * 2 + 120);
  for (const pos of [0, 417, 834]) data.set([255, 251, 144, 0], pos);
  const part = mp3Frames(data, false);
  assert.equal(part.consumed, 834);
  assert.ok(Math.abs(part.duration - (2 * 1152) / 44100) < 0.00001);
});
test('LLM references actual transcript IDs and phrases', () => {
  const raw = {
    summary_ja: '話題',
    background_ja: '背景',
    outline: [{ segment: 0, title_ja: '章', title_en: 'Chapter' }],
    vocabulary: [
      {
        segment: 0,
        term: 'quiet',
        meaning_ja: '静かな',
        example_en: 'quiet day',
      },
    ],
  };
  const segments = [{ start: 5, text: 'A quiet day.' }];
  assert.equal(materialize(raw, segments).vocabulary[0].start_sec, 5);
  raw.vocabulary[0].example_en = 'different quote';
  assert.throws(() => materialize(raw, segments));
});
test('double tap creates one job; failure can be retried without losing transcript', async () => {
  const DB = database();
  await DB.prepare("INSERT INTO shows VALUES('s','url','title',1)").run();
  await DB.prepare(
    "INSERT INTO episodes(id,show_id,guid,title,description,published,audio_url,segments) VALUES('e','s','g','t','','','url','[]')",
  ).run();
  let calls = 0;
  const env = {
    DB,
    PREP: {
      create: async () => {
        calls++;
      },
    },
  };
  await Promise.all([startPreparation(env, 'e'), startPreparation(env, 'e')]);
  assert.equal(calls, 1);
  await DB.prepare("UPDATE episodes SET status='failed'").run();
  await startPreparation(env, 'e');
  assert.equal(calls, 2);
  assert.equal(
    (await DB.prepare('SELECT segments FROM episodes').first()).segments,
    '[]',
  );
});

import { reconcile } from '../worker/jobs.js';
test('revisit repairs a missing instance using the same ID and unlocks a terminal one', async () => {
  const DB = database();
  await DB.prepare("INSERT INTO shows VALUES('s','url','title',1)").run();
  await DB.prepare(
    "INSERT INTO episodes(id,show_id,guid,title,description,published,audio_url,status,job) VALUES('e','s','g','t','','','url','working','same')",
  ).run();
  let status = 'unknown';
  let repairs = 0;
  const env = {
    DB,
    PREP: {
      get: async () => ({ status: async () => ({ status }) }),
      createBatch: async ([instance]) => {
        assert.equal(instance.id, 'same');
        repairs++;
        status = 'running';
      },
    },
  };
  await reconcile(env, 'e');
  await reconcile(env, 'e');
  assert.equal(repairs, 1);
  status = 'errored';
  await reconcile(env, 'e');
  assert.equal(
    (await DB.prepare('SELECT status FROM episodes').first()).status,
    'failed',
  );
});

import { audibleExpressions } from '../worker/text.js';
test('older primers with an absent term or wrong segment only show audible phrases', () => {
  const valid = {
    term: 'some words',
    example_en: 'Some words here',
    start_sec: 3,
  };
  assert.deepEqual(
    audibleExpressions(
      [valid, { ...valid, term: 'other phrase' }, { ...valid, start_sec: 4 }],
      [{ start: 3, text: 'Some words here.' }],
    ),
    [valid],
  );
});

test('timestamp collisions preserve both speakers and an expression must be a whole word', () => {
  const segments = [{start: 7, text: 'AI helps us.'}, {start: 7, text: 'She said so.'}];
  const good = {term: 'AI', example_en: 'AI helps', start_sec: 7};
  const bad = {...good, example_en: 'She said so.'};
  assert.deepEqual(audibleExpressions([good, bad], segments), [good]);
});
