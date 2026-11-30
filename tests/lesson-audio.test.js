import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from './db.js';
import { episodeAudio } from '../worker/lesson-audio.js';
import { episodePage } from '../worker/library.js';

const enclosure = 'https://open.live.bbc.co.uk/audio/example.mp3';
const lesson = 'https://www.bbc.co.uk/learningenglish/english/features/6-minute-english_2026/ep-260115';
const fixed = 'https://downloads.bbc.co.uk/learningenglish/features/6min/260115_example.mp3';
async function fixture() {
  const db = database();
  await db.prepare("INSERT INTO shows VALUES('s','feed','Example',1)").run();
  await db.prepare("INSERT INTO episodes(id,show_id,guid,title,description,published,audio_url) VALUES('e','s','g','Example',?,'2026-01-15',?)")
    .bind(lesson.replace('260115', '260108') + ' ' + lesson, enclosure).run();
  const row = await db.prepare("SELECT * FROM episodes WHERE id='e'").first();
  return { db, row };
}
const mp3 = () => new Response(new Uint8Array([0xff]), { status: 206, headers: { 'Content-Type': 'audio/mpeg' } });
const unexpected = () => assert.fail('unexpected upstream request');

test('playback and preparation share the pinned MP3 even if the lesson page changes', async () => {
  const { db, row } = await fixture();
  const fetcher = async (url, options) => {
    if (url === fixed) {
      assert.equal(options.headers.Range, 'bytes=0-0');
      return mp3();
    }
    assert.equal(url, lesson);
    return new Response('<a href="' + fixed.replace('260115', '260108') + '">older</a><a href="' + fixed + '">Audio</a>');
  };
  // The page and the workflow may be resolving concurrently.
  const [playback, study] = await Promise.all([
    episodePage(db, row.id, fetcher),
    episodeAudio(db, row, { preparing: true, fetcher }),
  ]);
  assert.equal(playback.episode.audio_url, fixed);
  assert.equal(study, fixed);
  assert.equal((await episodePage(db, row.id, unexpected)).episode.audio_url, fixed);
  const stored = await db.prepare('SELECT * FROM episodes').first();
  assert.equal(stored.audio_url, enclosure);
  assert.equal(await episodeAudio(db, stored, { preparing: true, fetcher: unexpected }), fixed);
});

test('resolve older BBC lesson links without the English language directory', async () => {
  const { db, row } = await fixture();
  const oldPage = lesson.replace('learningenglish/english/', 'learningenglish/');
  const fetcher = url => {
    if (url === fixed) return mp3();
    assert.equal(url, oldPage);
    return new Response('<a href="' + fixed + '">Download Audio</a>');
  };
  assert.equal(await episodeAudio(db, { ...row, description: oldPage }, { fetcher }), fixed);
});

test('an existing transcript, another show or another date keeps its original audio', async () => {
  const { db, row } = await fixture();
  for (const ep of [{ ...row, segments: '[]' }, { ...row, published: '2026-02-08' }, { ...row, audio_url: 'https://example.org/file.mp3' }])
    assert.equal(await episodeAudio(db, ep, { fetcher: unexpected }), ep.audio_url);
});

test('temporary failure permits listening and a later preparation retry', async () => {
  const { db, row } = await fixture();
  const fetcher = () => new Response('', { status: 503 });
  assert.equal((await episodePage(db, row.id, fetcher)).episode.audio_url, enclosure);
  await assert.rejects(episodeAudio(db, row, { preparing: true, fetcher }), /再試行/);
  assert.equal((await db.prepare('SELECT study_audio_url FROM episodes').first()).study_audio_url, null);
});

test('a missing lesson or ambiguous downloads keep the RSS enclosure', async () => {
  for (const response of [
    () => new Response('', { status: 404 }),
    () => new Response('<a href="' + fixed + '">One</a><a href="' + fixed.replace('example', 'alternate') + '">Two</a>'),
  ]) {
    const { db, row } = await fixture();
    assert.equal(await episodeAudio(db, row, { preparing: true, fetcher: response }), enclosure);
    assert.equal((await episodePage(db, row.id, unexpected)).episode.audio_url, enclosure);
  }
});

test('a dead download falls back to RSS, while an unavailable server can recover', async () => {
  for (const status of [404, 503]) {
    const { db, row } = await fixture();
    const endpoint = (url) => url === fixed
      ? new Response('', { status })
      : new Response('<a href="' + fixed + '">Download Audio</a>');
    assert.equal((await episodePage(db, row.id, endpoint)).episode.audio_url, enclosure);
    if (status === 404) {
      assert.equal(await episodeAudio(db, row, { preparing: true, fetcher: endpoint }), enclosure);
    } else {
      await assert.rejects(episodeAudio(db, row, { preparing: true, fetcher: endpoint }), /再試行/);
      const recovered = url => url === fixed ? mp3() : endpoint(url);
      assert.equal((await episodePage(db, row.id, recovered)).episode.audio_url, fixed);
    }
  }
});
