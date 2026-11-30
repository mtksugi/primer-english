import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, seconds } from '../worker/library.js';
import { publicUrl, download } from '../worker/net.js';
import { allowed } from '../worker/access.js';
const feed = 'https://example.org/feed.rss';
test('RSS with one item, CDATA, missing date, secure enclosure and VTT', () => {
  const xml =
    '<rss><channel><title>Show</title><item><title>Title</title><description><![CDATA[<p>Some text</p>]]></description><guid>0001</guid><itunes:duration>1:01:02</itunes:duration><enclosure url="http://example.org/a.mp3" type="audio/mpeg"/><podcast:transcript url="/s.vtt" type="text/vtt"/></item></channel></rss>';
  const {
    items: [e],
  } = parseFeed(xml, feed);
  assert.equal(e.guid, '0001');
  assert.equal(e.audio, 'https://example.org/a.mp3');
  assert.equal(e.duration, 3662);
  assert.equal(e.description, 'Some text');
  assert.equal(e.transcript, 'https://example.org/s.vtt');
});
test('empty feeds and invalid durations', () => {
  assert.throws(() => parseFeed('<rss/>', feed));
  assert.equal(seconds('Unknown'), null);
});
test('URLs validated before fetch and after redirect', async () => {
  assert.throws(() => publicUrl('http://localhost/'));
  assert.throws(() => publicUrl('http://127.0.0.1'));
  await assert.rejects(
    download(feed, {
      limit: 16,
      fetcher: async () =>
        new Response(null, {
          status: 301,
          headers: { location: 'http://127.0.0.1' },
        }),
    }),
  );
  await assert.rejects(
    download(feed, { limit: 1, fetcher: async () => new Response('too big') }),
  );
});
test('all production routes fail closed without a validated Access identity', async () => {
  assert.equal(
    await allowed(new Request('https://real.example/api/shows'), {
      LOCAL_DEV: 'yes',
    }),
    false,
  );
  assert.equal(
    await allowed(new Request('http://127.0.0.1'), { LOCAL_DEV: 'yes' }),
    true,
  );
});

import { database } from './db.js';
import { syncFeed, showPage, episodePage } from '../worker/library.js';
test('refresh keeps a cached episode, invalidates it when the audio changes', async () => {
  const db = database();
  const source = (name) => async () =>
    new Response(
      '<rss><channel><title>Test</title><item><guid>x</guid><title>One</title><enclosure url="https://example.org/' +
        name +
        '.mp3"/></item></channel></rss>',
    );
  const { id } = await syncFeed(db, feed, source('first'));
  const {
    episodes: [e],
  } = await showPage(db, id);
  await db
    .prepare(
      "UPDATE episodes SET status='ready',primer='{}',segments='[]',job='old',study_audio_url='https://example.org/study.mp3' WHERE id=?",
    )
    .bind(e.id)
    .run();
  await syncFeed(db, feed, source('first'));
  const old = await episodePage(db, e.id);
  assert.equal(old.episode.status, 'ready');
  assert.equal(old.episode.audio_url, 'https://example.org/study.mp3');
  await syncFeed(db, feed, source('second'));
  const changed = await episodePage(db, e.id);
  assert.equal(changed.primer, null);
  assert.equal(changed.episode.audio_url, 'https://example.org/second.mp3');
  assert.equal((await showPage(db, id)).episodes.length, 1);
});

test('reads numeric punctuation in RSS titles and HTML descriptions', () => {
  const xml =
    '<rss><channel><title>Show</title><item><title><![CDATA[Math &#038; AI]]></title><description><![CDATA[<p>what&#8217;s next</p>]]></description><enclosure url="https://example.org/a.mp3"/></item></channel></rss>';
  const [e] = parseFeed(xml, feed).items;
  assert.equal(e.title, 'Math & AI');
  assert.equal(e.description, 'what’s next');
});
