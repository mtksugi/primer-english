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
import { syncFeed, showPage, episodePage, recordPlay } from '../worker/library.js';
import { api } from '../worker/api.js';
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
      "UPDATE episodes SET status='ready',primer='{}',segments='[]',job='old' WHERE id=?",
    )
    .bind(e.id)
    .run();
  await syncFeed(db, feed, source('first'));
  assert.equal((await episodePage(db, e.id)).episode.status, 'ready');
  await syncFeed(db, feed, source('second'));
  assert.equal((await episodePage(db, e.id)).primer, null);
  assert.equal((await showPage(db, id)).episodes.length, 1);
});

test('reads numeric punctuation in RSS titles and HTML descriptions', () => {
  const xml =
    '<rss><channel><title>Show</title><item><title><![CDATA[Math &#038; AI]]></title><description><![CDATA[<p>what&#8217;s next</p>]]></description><enclosure url="https://example.org/a.mp3"/></item></channel></rss>';
  const [e] = parseFeed(xml, feed).items;
  assert.equal(e.title, 'Math & AI');
  assert.equal(e.description, 'what’s next');
});

test('recordPlay increments only the target episode and syncFeed preserves play_count', async () => {
  const db = database();
  const source = (audioName) => async () =>
    new Response(
      '<rss><channel><title>Test</title>' +
        `<item><guid>ep1</guid><title>First</title><pubDate>Tue, 02 Dec 2026 00:00:00 GMT</pubDate><enclosure url="https://example.org/${audioName}1.mp3"/></item>` +
        `<item><guid>ep2</guid><title>Second</title><pubDate>Mon, 01 Dec 2026 00:00:00 GMT</pubDate><enclosure url="https://example.org/${audioName}2.mp3"/></item>` +
        '</channel></rss>',
    );
  const { id } = await syncFeed(db, feed, source('a'));
  let { episodes } = await showPage(db, id);
  assert.equal(episodes[0].play_count, 0);
  assert.equal(episodes[1].play_count, 0);

  assert.deepEqual(await recordPlay(db, episodes[0].id), { play_count: 1 });
  assert.deepEqual(await recordPlay(db, episodes[0].id), { play_count: 2 });
  ({ episodes } = await showPage(db, id));
  assert.equal(episodes[0].play_count, 2);
  assert.equal(episodes[1].play_count, 0);

  await assert.rejects(() => recordPlay(db, 'missing-id'), { status: 404 });

  // Refreshing the feed (same audio or replaced audio) keeps play_count.
  await syncFeed(db, feed, source('a'));
  ({ episodes } = await showPage(db, id));
  assert.equal(episodes[0].play_count, 2);
  await syncFeed(db, feed, source('b'));
  ({ episodes } = await showPage(db, id));
  assert.equal(episodes[0].play_count, 2);
  assert.equal(episodes[1].play_count, 0);
});

test('api routes POST /api/episodes/:id/played and enforces origin, content-type, method, and 404', async () => {
  const db = database();
  const { id: showId } = await syncFeed(db, feed, async () =>
    new Response(
      '<rss><channel><title>Test</title><item><guid>ep1</guid><title>First</title><enclosure url="https://example.org/1.mp3"/></item></channel></rss>',
    ),
  );
  const {
    episodes: [ep],
  } = await showPage(db, showId);
  const url = `https://primer.example/api/episodes/${ep.id}/played`;

  assert.deepEqual(
    await api(
      new Request(url, {
        method: 'POST',
        headers: {
          origin: 'https://primer.example',
          'content-type': 'application/json',
        },
        body: '{}',
      }),
      { DB: db },
    ),
    { play_count: 1 },
  );

  // Missing or mismatched Origin or non-JSON Content-Type fails with 403.
  await assert.rejects(
    () =>
      api(
        new Request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        }),
        { DB: db },
      ),
    { status: 403 },
  );
  await assert.rejects(
    () =>
      api(
        new Request(url, {
          method: 'POST',
          headers: {
            origin: 'https://evil.example',
            'content-type': 'application/json',
          },
          body: '{}',
        }),
        { DB: db },
      ),
    { status: 403 },
  );
  await assert.rejects(
    () =>
      api(
        new Request(url, {
          method: 'POST',
          headers: {
            origin: 'https://primer.example',
            'content-type': 'text/plain',
          },
          body: '{}',
        }),
        { DB: db },
      ),
    { status: 403 },
  );

  // Unknown episode returns 404; unsupported methods are rejected.
  await assert.rejects(
    () =>
      api(
        new Request('https://primer.example/api/episodes/unknown/played', {
          method: 'POST',
          headers: {
            origin: 'https://primer.example',
            'content-type': 'application/json',
          },
          body: '{}',
        }),
        { DB: db },
      ),
    { status: 404 },
  );
  await assert.rejects(
    () => api(new Request(url, { method: 'GET' }), { DB: db }),
    { status: 404 },
  );
  await assert.rejects(
    () => api(new Request(url, { method: 'DELETE' }), { DB: db }),
    { status: 405 },
  );
});
