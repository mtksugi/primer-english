import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from './db.js';
import { audioKey, cacheAudio, parseByteRange, readTrimMeta, serveAudio, trimCachedAudio } from '../worker/audio.js';
import { allowed } from '../worker/access.js';
import { audioPart, findMp3TrimRange } from '../worker/transcript.js';
import { materialize, resolveContentRange, sliceSegments, trimPrimerData } from '../worker/primer.js';
import { audibleExpressions } from '../worker/text.js';
import { episodePage, reviewPage, syncFeed } from '../worker/library.js';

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

function syntheticCbrMp3(
  frameCount,
  { id3v2 = 0, id3v2Footer = false, id3v1 = false, vbrAt = -1, vbrTag = null, alternatePadding = false, trailingGarbage = 0 } = {},
) {
  // MPEG1 Layer3 128kbps 44.1kHz -> 417 bytes (padding=0) or 418 bytes (padding=1), ~0.0261224s/frame.
  const frameLengths = Array.from({ length: frameCount }, (_, i) =>
    alternatePadding && i % 2 === 1 ? 418 : 417,
  );
  const audioBytes = frameLengths.reduce((n, l) => n + l, 0);
  const headerBytes = id3v2 + (id3v2 >= 10 && id3v2Footer ? 10 : 0);
  const total = headerBytes + audioBytes + (id3v1 ? 128 : 0) + trailingGarbage;
  const bytes = new Uint8Array(total);
  if (id3v2 >= 10) {
    bytes.set([73, 68, 51, 4, 0, id3v2Footer ? 16 : 0], 0);
    const body = id3v2 - 10;
    bytes[6] = (body >> 21) & 127;
    bytes[7] = (body >> 14) & 127;
    bytes[8] = (body >> 7) & 127;
    bytes[9] = body & 127;
  }
  let p = headerBytes;
  for (let i = 0; i < frameCount; i++) {
    if (i === vbrAt) {
      bytes.set([255, 251, 0x50, 0], p);
      break;
    }
    const pad = frameLengths[i] === 418 ? 2 : 0;
    bytes.set([255, 251, 0x90 | pad, 0], p);
    if (i === 0 && vbrTag) {
      bytes.set(new TextEncoder().encode(vbrTag), p + 36);
    }
    p += frameLengths[i];
  }
  if (id3v1 && vbrAt < 0) bytes.set([84, 65, 71], headerBytes + audioBytes); // "TAG"
  return bytes;
}

test('findMp3TrimRange handles full, leading-only, trailing-only, padded CBR and rejects VBR/Info/VBRI/corrupt', () => {
  // 1000 frames ≈ 26.12s. Trim both leading and trailing ads.
  const cbr = syntheticCbrMp3(1000, { id3v2: 64, id3v2Footer: true, id3v1: true, alternatePadding: true });
  const range = findMp3TrimRange(cbr, 5, 20);
  assert.ok(range);
  assert.ok(range.startByte > 74);
  assert.ok(range.endByte < cbr.length - 128);
  assert.ok(range.trimStartSec <= 4.75 && range.trimStartSec >= 4.7);
  assert.ok(range.trimEndSec >= 20.5 && range.trimEndSec <= 20.55);

  // Leading-only trim preserves audio to the last frame.
  const leadOnly = findMp3TrimRange(cbr, 5, null);
  assert.ok(leadOnly);
  assert.ok(leadOnly.trimStartSec > 4.5);
  assert.equal(leadOnly.endByte, cbr.length - 128);

  // Trailing-only trim keeps byte 0 of audio (trimStartSec === 0).
  const trailOnly = findMp3TrimRange(cbr, 0, 20);
  assert.ok(trailOnly);
  assert.equal(trailOnly.trimStartSec, 0);
  assert.equal(trailOnly.startByte, 74);
  assert.ok(trailOnly.endByte < cbr.length - 128);

  // Reject Xing/Info/VBRI headers, VBR bitrate change, trailing garbage, < minKeep, NaN, or tiny trim.
  for (const tag of ['Xing', 'Info', 'VBRI']) {
    assert.equal(findMp3TrimRange(syntheticCbrMp3(1000, { vbrTag: tag }), 5, 20), null);
  }
  assert.equal(findMp3TrimRange(syntheticCbrMp3(1000, { vbrAt: 10 }), 5, 20), null);
  assert.equal(findMp3TrimRange(syntheticCbrMp3(1000, { trailingGarbage: 64 }), 5, 20), null);
  assert.equal(findMp3TrimRange(new TextEncoder().encode('not an mp3'), 5, 20), null);
  assert.equal(findMp3TrimRange(cbr, 1, 25.5), null);
  assert.equal(findMp3TrimRange(cbr, 10, 12), null); // kept < 10s
  assert.equal(findMp3TrimRange(cbr, 5, Number.NaN), null);
});

test('resolveContentRange clamps around chapters/vocabulary, reviewPage matches decimal shifted times, and syncFeed keeps trimmed duration', async () => {
  const segs = [
    { start: 0, end: 50, text: 'Sponsored by Example Corp.' },
    { start: 50, end: 100, text: 'Welcome to the show.' },
    { start: 100, end: 180, text: 'A blanket ban is discussed here.' },
    { start: 180, end: 250, text: 'Thanks for listening, goodbye.' },
    { start: 250, end: 300, text: 'Sponsored again by Example Corp.' },
  ];
  const raw = {
    summary_ja: '要約',
    background_ja: '背景',
    content_start_segment: 2, // too late: misses welcome, outline starts at 1
    content_end_segment: 3,
    outline: [{ segment: 1, title_ja: '導入', title_en: 'Intro' }],
    vocabulary: [{ segment: 2, term: 'blanket ban', meaning_ja: '一律禁止', example_en: 'A blanket ban' }],
  };
  const range = resolveContentRange(raw, segs);
  assert.deepEqual(range, { start: 1, end: 3 });

  // Over-aggressive trim (>60% cut) falls back to full range.
  const crazy = resolveContentRange({ content_start_segment: 3, content_end_segment: 3 }, segs);
  assert.deepEqual(crazy, { start: 0, end: 4 });

  const primer = materialize(raw, segs);
  const trimmed = trimPrimerData(primer, segs, range, 49.75);
  assert.equal(trimmed.segments.length, 3);
  assert.equal(trimmed.segments[0].start, 0.25);
  assert.equal(trimmed.primer.outline[0].start_sec, 0.25);
  assert.equal(trimmed.primer.vocabulary[0].start_sec, 50.25);
  assert.equal(audibleExpressions(trimmed.primer.vocabulary, trimmed.segments).length, 1);

  // Verify SQLite reviewPage JSON timestamp join matches decimal shifted timestamps and syncFeed preserves trimmed duration.
  const DB = database();
  const rss = '<rss><channel><title>Show</title><item><guid>g1</guid><title>Ep</title><itunes:duration>5:00</itunes:duration><enclosure url="https://example.org/ep.mp3" type="audio/mpeg"/></item></channel></rss>';
  await syncFeed(DB, 'https://example.org/feed.xml', async () => new Response(rss));
  const { id } = await DB.prepare('SELECT id FROM episodes').first();
  await DB.prepare("UPDATE episodes SET segments=?,primer=?,duration=200,status='ready' WHERE id=?")
    .bind(JSON.stringify(trimmed.segments), JSON.stringify(trimmed.primer), id)
    .run();
  const review = await reviewPage(DB, '1');
  assert.equal(review.episodes.length, 1);
  assert.equal(review.episodes[0].expressions[0].term, 'blanket ban');

  await syncFeed(DB, 'https://example.org/feed.xml', async () => new Response(rss));
  assert.equal((await episodePage(DB, id)).episode.duration, 200);
});

test('trimCachedAudio trims R2 CBR MP3 idempotently, preserves contentRange metadata, and prevents head->get double trim', async () => {
  const AUDIO = memoryBucket();
  const url = 'https://example.org/bbc.mp3';
  const cbr = syntheticCbrMp3(1000, { id3v2: 64 });
  await AUDIO.put(audioKey('ep1'), cbr, {
    httpMetadata: { contentType: 'audio/mpeg' },
    customMetadata: { audioUrl: url },
  });

  // Aborted when shouldCommit returns false.
  const skipped = await trimCachedAudio({ AUDIO }, 'ep1', url, 5, 20, {
    contentRange: { start: 1, end: 3 },
    shouldCommit: async () => false,
  });
  assert.equal(skipped, null);
  assert.equal(AUDIO.store.get(audioKey('ep1')).bytes.length, cbr.length);

  // Skipped when exceeding maxBytes.
  const tooBig = await trimCachedAudio({ AUDIO }, 'ep1', url, 5, 20, { maxBytes: 100 });
  assert.equal(tooBig, null);

  // First trim overwrites R2 with smaller CBR slice and persists trim metadata.
  const first = await trimCachedAudio({ AUDIO }, 'ep1', url, 5, 20, {
    contentRange: { start: 1, end: 3 },
  });
  assert.ok(first);
  assert.equal(first.contentStart, 1);
  assert.equal(first.contentEnd, 3);
  const afterFirst = AUDIO.store.get(audioKey('ep1'));
  assert.ok(afterFirst.bytes.length < cbr.length);
  assert.deepEqual(readTrimMeta(afterFirst, url), first);

  // Retry (even with a different contentRange) returns stored metadata without double-trimming.
  const second = await trimCachedAudio({ AUDIO }, 'ep1', url, 5, 20, {
    contentRange: { start: 2, end: 4 },
  });
  assert.deepEqual(second, first);
  assert.equal(AUDIO.store.get(audioKey('ep1')).bytes.length, afterFirst.bytes.length);

  // Cross-workflow retry: sliceSegments aligns untrimmed segments to prior R2 trim metadata.
  const rawSegs = [
    { start: 0, end: 5, text: 'Ad' },
    { start: 5, end: 12, text: 'Intro' },
    { start: 12, end: 16, text: 'Middle' },
    { start: 16, end: 20, text: 'End' },
    { start: 20, end: 26, text: 'Post ad' },
  ];
  const recovered = sliceSegments(
    rawSegs,
    { start: first.contentStart, end: first.contentEnd },
    first.trimStartSec,
  );
  assert.equal(recovered.length, 3);
  assert.equal(recovered[0].text, 'Intro');
  assert.ok(recovered[0].start < 0.5);
});
