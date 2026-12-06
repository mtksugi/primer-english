import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from './db.js';
import { audioKey, cacheAudio, parseByteRange, serveAudio } from '../worker/audio.js';
import { allowed } from '../worker/access.js';
import { audioPart } from '../worker/transcript.js';
import { episodePage, syncFeed } from '../worker/library.js';

function memoryBucket() {
  const store = new Map();
  const aborted = [];
  let version = 0;
  return {
    store,
    aborted,
    async put(key, data, options = {}) {
      const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data);
      version++;
      store.set(key, {
        bytes,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
        httpEtag: '"etag-' + version + '-' + bytes.length + '"',
      });
    },
    async createMultipartUpload(key, options = {}) {
      const uploaded = new Map();
      return {
        async uploadPart(partNumber, data) {
          uploaded.set(partNumber, data.slice());
          return { partNumber, etag: 'p' + partNumber };
        },
        async complete(parts) {
          const ordered = parts.map((p) => uploaded.get(p.partNumber));
          const total = ordered.reduce((n, b) => n + b.length, 0);
          const bytes = new Uint8Array(total);
          let pos = 0;
          for (const chunk of ordered) {
            bytes.set(chunk, pos);
            pos += chunk.length;
          }
          version++;
          store.set(key, {
            bytes,
            httpMetadata: options.httpMetadata || {},
            customMetadata: options.customMetadata || {},
            httpEtag: '"etag-' + version + '-' + bytes.length + '"',
          });
        },
        async abort() {
          aborted.push(key);
        },
      };
    },
    async head(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        size: entry.bytes.length,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        httpEtag: entry.httpEtag,
      };
    },
    async get(key, options = {}) {
      const entry = store.get(key);
      if (!entry) return null;
      const offset = options.range?.offset ?? 0;
      const length = options.range?.length ?? entry.bytes.length - offset;
      const slice = entry.bytes.subarray(offset, offset + length);
      return {
        size: entry.bytes.length,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        httpEtag: entry.httpEtag,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return slice.slice().buffer;
        },
      };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function streamResponse(chunks, headers = {}) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    { status: 200, headers },
  );
}

test('parseByteRange handles standard single byte ranges and rejects invalid spans', () => {
  assert.deepEqual(parseByteRange('bytes=0-0', 100), { offset: 0, end: 0, length: 1 });
  assert.deepEqual(parseByteRange('BYTES=0-1', 100), { offset: 0, end: 1, length: 2 });
  assert.deepEqual(parseByteRange('bytes=10-', 100), { offset: 10, end: 99, length: 90 });
  assert.deepEqual(parseByteRange('bytes=-5', 100), { offset: 95, end: 99, length: 5 });
  assert.deepEqual(parseByteRange('bytes=0-999', 100), { offset: 0, end: 99, length: 100 });
  assert.deepEqual(parseByteRange('bytes=-200', 100), { offset: 0, end: 99, length: 100 });
  assert.equal(parseByteRange('bytes=100-', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=50-10', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=-0', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=0-1', 0), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=99999999999999999999-1', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=-', 100), null);
  assert.equal(parseByteRange('bytes=abc-def', 100), null);
  assert.equal(parseByteRange('bytes=0-1, 2-3', 100), null);
  assert.equal(parseByteRange('items=0-1', 100), null);
});

test('cacheAudio stores single and multipart streams, normalizes MIME, and aborts on errors or stale jobs', async () => {
  const AUDIO = memoryBucket();
  const small = new Uint8Array([1, 2, 3, 4]);
  const single = await cacheAudio({ AUDIO }, 'ep1', 'https://example.org/ep1.mp3', {
    fetcher: async () => streamResponse([small], { 'content-type': 'audio/mpeg; charset=binary' }),
    chunkBytes: 10,
  });
  assert.deepEqual(single, { size: 4, contentType: 'audio/mpeg' });
  assert.deepEqual(AUDIO.store.get(audioKey('ep1')).bytes, small);
  assert.equal(AUDIO.store.get(audioKey('ep1')).customMetadata.audioUrl, 'https://example.org/ep1.mp3');

  // Exact multiple of chunkBytes and video/mp4 -> audio/mp4 normalization.
  const exact = await cacheAudio({ AUDIO }, 'ep-exact', 'https://example.org/ep.m4a', {
    fetcher: async () =>
      streamResponse([new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8])], {
        'content-type': 'video/mp4',
      }),
    chunkBytes: 4,
  });
  assert.deepEqual(exact, { size: 8, contentType: 'audio/mp4' });
  assert.equal(AUDIO.store.get(audioKey('ep-exact')).httpMetadata.contentType, 'audio/mp4');

  // Multipart with remainder.
  const multi = await cacheAudio({ AUDIO }, 'ep2', 'https://example.org/ep2.mp3', {
    fetcher: async () =>
      streamResponse(
        [new Uint8Array([1, 2, 3, 4, 5, 6]), new Uint8Array([7, 8, 9, 10, 11])],
        { 'content-type': 'application/octet-stream' },
      ),
    chunkBytes: 4,
  });
  assert.deepEqual(multi, { size: 11, contentType: 'audio/mpeg' });
  assert.deepEqual(
    AUDIO.store.get(audioKey('ep2')).bytes,
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
  );

  // Stale job aborts before committing.
  const stale = await cacheAudio({ AUDIO }, 'ep-stale', 'https://example.org/stale.mp3', {
    fetcher: async () => streamResponse([new Uint8Array([1, 2, 3, 4, 5])], { 'content-type': 'audio/mpeg' }),
    chunkBytes: 4,
    shouldCommit: async () => false,
  });
  assert.equal(stale, null);
  assert.equal(AUDIO.store.has(audioKey('ep-stale')), false);
  assert.ok(AUDIO.aborted.includes(audioKey('ep-stale')));

  // Announced Content-Length over limit fails fast.
  await assert.rejects(
    () =>
      cacheAudio({ AUDIO }, 'ep-big-header', 'https://example.org/big.mp3', {
        fetcher: async () =>
          streamResponse([new Uint8Array(2)], {
            'content-type': 'audio/mpeg',
            'content-length': '100',
          }),
        limit: 8,
      }),
    /サイズを超えて/,
  );

  // Streamed overflow aborts multipart upload.
  await assert.rejects(
    () =>
      cacheAudio({ AUDIO }, 'ep3', 'https://example.org/ep3.mp3', {
        fetcher: async () =>
          streamResponse([new Uint8Array(5), new Uint8Array(5)], {
            'content-type': 'audio/mpeg',
          }),
        chunkBytes: 4,
        limit: 8,
      }),
    /サイズを超えて/,
  );
  assert.ok(AUDIO.aborted.includes(audioKey('ep3')));
  assert.equal(AUDIO.store.has(audioKey('ep3')), false);

  // Empty body rejected with 502.
  await assert.rejects(
    () =>
      cacheAudio({ AUDIO }, 'ep-empty', 'https://example.org/empty.mp3', {
        fetcher: async () => streamResponse([], { 'content-type': 'audio/mpeg' }),
      }),
    (err) => err.status === 502,
  );

  // Non-audio MIME rejected with 422.
  await assert.rejects(
    () =>
      cacheAudio({ AUDIO }, 'ep4', 'https://example.org/ep4.html', {
        fetcher: async () =>
          streamResponse([new TextEncoder().encode('<html/>')], {
            'content-type': 'text/html',
          }),
      }),
    /音声形式/,
  );
});

test('audioPart reads single and multi-chunk MP3 ranges from R2 and guards size mismatches', async () => {
  const AUDIO = memoryBucket();
  const payload = new Uint8Array([10, 20, 30, 40]);
  await AUDIO.put(audioKey('ep1'), payload, { httpMetadata: { contentType: 'audio/mpeg' } });
  let seen = null;
  const part = await audioPart(
    'ep1',
    payload.length,
    {
      AUDIO,
      AI: {
        async run(model, input) {
          seen = { model, audio: input.audio };
          return { segments: [{ start: 1, end: 3, text: 'hello world' }] };
        },
      },
    },
    0,
    0,
  );
  assert.equal(seen.model, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(seen.audio, Buffer.from(payload).toString('base64'));
  assert.deepEqual(part, {
    rows: [{ start: 1, end: 3, text: 'hello world' }],
    next: null,
    time: 0,
  });

  // Multi-chunk MP3 (3 valid 417-byte frames) read with chunkSize=900 -> consumes 2 frames (834 bytes), then last frame.
  const frames = new Uint8Array(417 * 3);
  for (const pos of [0, 417, 834]) frames.set([255, 251, 144, 0], pos);
  await AUDIO.put(audioKey('ep-multi'), frames, { httpMetadata: { contentType: 'audio/mpeg' } });
  const env = {
    AUDIO,
    AI: { async run() { return { segments: [{ start: 0, end: 0.02, text: 'hi' }] }; } },
  };
  const first = await audioPart('ep-multi', frames.length, env, 0, 0, 900);
  assert.equal(first.next, 834);
  assert.ok(first.time > 0.05);
  const second = await audioPart('ep-multi', frames.length, env, first.next, first.time, 900);
  assert.equal(second.next, null);
  assert.ok(second.rows[0].start > 0.05);

  // Size mismatch rejected cleanly.
  await assert.rejects(
    () => audioPart('ep1', payload.length + 10, env, 0, 0),
    (err) => err.status === 502,
  );
});

test('serveAudio returns 200, 206, 416, HEAD, If-Range, size-change retry, source mismatch and 302 fallback', async () => {
  const DB = database();
  const AUDIO = memoryBucket();
  const rssUrl = 'https://example.org/ep1.mp3';
  await DB.prepare("INSERT INTO shows VALUES('s','https://example.org/feed.xml','Show',1)").run();
  await DB.prepare(
    "INSERT INTO episodes(id,show_id,guid,title,description,published,audio_url,status) VALUES('ep1','s','g1','Title','','2026-12-01',?,'ready')",
  ).bind(rssUrl).run();
  const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  await AUDIO.put(audioKey('ep1'), bytes, {
    httpMetadata: { contentType: 'audio/mpeg' },
    customMetadata: { audioUrl: rssUrl },
  });

  assert.equal(
    await allowed(new Request('https://app.test/api/episodes/ep1/audio'), { LOCAL_DEV: 'yes' }),
    false,
  );

  const env = { DB, AUDIO };
  const head = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', { method: 'HEAD' }),
    env,
    'ep1',
  );
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  const etag = head.headers.get('etag');
  assert.ok(etag);

  const full = await serveAudio(new Request('https://app.test/api/episodes/ep1/audio'), env, 'ep1');
  assert.equal(full.status, 200);
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()), bytes);

  const partial = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', {
      headers: { Range: 'bytes=2-5', 'If-Range': etag },
    }),
    env,
    'ep1',
  );
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(partial.headers.get('content-length'), '4');
  assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), new Uint8Array([2, 3, 4, 5]));

  // Suffix range.
  const suffix = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', { headers: { Range: 'bytes=-3' } }),
    env,
    'ep1',
  );
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 7-9/10');
  assert.deepEqual(new Uint8Array(await suffix.arrayBuffer()), new Uint8Array([7, 8, 9]));

  // Mismatched If-Range returns full 200.
  const staleIfRange = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', {
      headers: { Range: 'bytes=2-5', 'If-Range': '"old-etag"' },
    }),
    env,
    'ep1',
  );
  assert.equal(staleIfRange.status, 200);
  assert.deepEqual(new Uint8Array(await staleIfRange.arrayBuffer()), bytes);

  // Malformed Range returns full 200.
  const malformed = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', {
      headers: { Range: 'bytes=0-1, 2-3' },
    }),
    env,
    'ep1',
  );
  assert.equal(malformed.status, 200);

  const badRange = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', {
      headers: { Range: 'bytes=20-30' },
    }),
    env,
    'ep1',
  );
  assert.equal(badRange.status, 416);
  assert.equal(badRange.headers.get('content-range'), 'bytes */10');

  // Object replaced between head() and get() recomputes range safely against new size.
  const originalHead = AUDIO.head.bind(AUDIO);
  let mutated = false;
  AUDIO.head = async (key) => {
    const meta = await originalHead(key);
    if (!mutated) {
      mutated = true;
      await AUDIO.put(key, new Uint8Array([10, 11, 12, 13, 14, 15]), {
        httpMetadata: { contentType: 'audio/mpeg' },
        customMetadata: { audioUrl: rssUrl },
      });
    }
    return meta;
  };
  const retried = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', { headers: { Range: 'bytes=-2' } }),
    env,
    'ep1',
  );
  AUDIO.head = originalHead;
  assert.equal(retried.status, 206);
  assert.equal(retried.headers.get('content-range'), 'bytes 4-5/6');
  assert.deepEqual(new Uint8Array(await retried.arrayBuffer()), new Uint8Array([14, 15]));

  // Stale customMetadata.audioUrl falls back to 302 RSS URL.
  await AUDIO.put(audioKey('ep1'), bytes, {
    httpMetadata: { contentType: 'audio/mpeg' },
    customMetadata: { audioUrl: 'https://example.org/other.mp3' },
  });
  const mismatched = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio'),
    env,
    'ep1',
  );
  assert.equal(mismatched.status, 302);
  assert.equal(mismatched.headers.get('location'), rssUrl);

  // Missing R2 object or missing AUDIO binding falls back to 302.
  await AUDIO.delete(audioKey('ep1'));
  const expired = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio', { headers: { Range: 'bytes=0-1' } }),
    env,
    'ep1',
  );
  assert.equal(expired.status, 302);
  assert.equal(expired.headers.get('location'), rssUrl);

  const noBinding = await serveAudio(
    new Request('https://app.test/api/episodes/ep1/audio'),
    { DB },
    'ep1',
  );
  assert.equal(noBinding.status, 302);

  await assert.rejects(
    () => serveAudio(new Request('https://app.test/api/episodes/nope/audio'), env, 'nope'),
    (err) => err.status === 404,
  );
});

test('episodePage checks ready state, customMetadata, and R2 outages; syncFeed removes stale R2 audio', async () => {
  const DB = database();
  const AUDIO = memoryBucket();
  const rss = (audio) =>
    `<rss><channel><title>Show</title><item><guid>g1</guid><title>Ep</title><enclosure url="${audio}" type="audio/mpeg"/></item></channel></rss>`;
  const feed = 'https://example.org/feed.xml';
  await syncFeed(DB, feed, async () => new Response(rss('https://example.org/v1.mp3')), AUDIO);
  const { id } = await DB.prepare('SELECT id FROM episodes').first();
  await AUDIO.put(audioKey(id), new Uint8Array([1, 2, 3]), {
    customMetadata: { audioUrl: 'https://example.org/v1.mp3' },
  });

  // Not ready -> keeps RSS URL.
  assert.equal((await episodePage(DB, id, { AUDIO })).episode.audio_url, 'https://example.org/v1.mp3');
  await DB.prepare("UPDATE episodes SET status='ready' WHERE id=?").bind(id).run();
  assert.equal(
    (await episodePage(DB, id, { AUDIO })).episode.audio_url,
    '/api/episodes/' + id + '/audio',
  );

  // Transient R2 outage falls back to RSS URL instead of 500.
  assert.equal(
    (await episodePage(DB, id, { AUDIO: { async head() { throw new Error('R2 down'); } } })).episode.audio_url,
    'https://example.org/v1.mp3',
  );

  // Mismatched customMetadata falls back to RSS URL.
  await AUDIO.put(audioKey(id), new Uint8Array([1, 2, 3]), {
    customMetadata: { audioUrl: 'https://example.org/wrong.mp3' },
  });
  assert.equal((await episodePage(DB, id, { AUDIO })).episode.audio_url, 'https://example.org/v1.mp3');

  // Restored matching object stays on same URL refresh, removed on URL change.
  await AUDIO.put(audioKey(id), new Uint8Array([1, 2, 3]), {
    customMetadata: { audioUrl: 'https://example.org/v1.mp3' },
  });
  await syncFeed(DB, feed, async () => new Response(rss('https://example.org/v1.mp3')), AUDIO);
  assert.equal(AUDIO.store.has(audioKey(id)), true);

  await syncFeed(DB, feed, async () => new Response(rss('https://example.org/v2.mp3')), AUDIO);
  assert.equal(AUDIO.store.has(audioKey(id)), false);
  assert.equal((await episodePage(DB, id, { AUDIO })).episode.audio_url, 'https://example.org/v2.mp3');
});
