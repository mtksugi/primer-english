import { concatBytes, openPublic, RequestError } from './net.js';
import { findMp3TrimRange } from './transcript.js';

export const audioKey = (id) => 'audio/' + id;
export const maxAudioBytes = 128 * 1024 * 1024;
export const maxTrimBytes = 24 * 1024 * 1024;
const partSize = 5 * 1024 * 1024;
const validAudioType = /^audio\/[a-z0-9.+-]+$/;

export function parseByteRange(header, size) {
  if (!header || !/^bytes=/i.test(header)) return null;
  const spec = header.slice(6).trim();
  if (!spec || spec.includes(',')) return null;
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match || (!match[1] && !match[2])) return null;
  if (size <= 0) return 'unsatisfiable';
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    const rawEnd = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isFinite(rawEnd))
      return 'unsatisfiable';
    end = Math.min(rawEnd, size - 1);
    if (start >= size || start > end) return 'unsatisfiable';
  }
  return { offset: start, end, length: end - start + 1 };
}

function normalizeAudioType(rawType) {
  if (!rawType) return 'audio/mpeg';
  if (validAudioType.test(rawType)) return rawType;
  if (rawType === 'video/mp4') return 'audio/mp4';
  if (['application/octet-stream', 'binary/octet-stream'].includes(rawType))
    return 'audio/mpeg';
  return null;
}

export function matchesAudioSource(meta, audioUrl) {
  return Boolean(meta && meta.customMetadata?.audioUrl === audioUrl);
}

export async function cacheAudio(
  env,
  id,
  audioUrl,
  {
    fetcher = fetch,
    limit = maxAudioBytes,
    chunkBytes = partSize,
    shouldCommit = async () => true,
  } = {},
) {
  const response = await openPublic(audioUrl, {
    headers: { 'Accept-Encoding': 'identity' },
    fetcher,
    timeout: 120000,
  });
  const rawType =
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ||
    '';
  const contentType = normalizeAudioType(rawType);
  if (!contentType) {
    await response.body?.cancel();
    throw new RequestError('音声形式を確認できませんでした。', 422);
  }
  const announced = Number(response.headers.get('content-length'));
  if (announced > limit) {
    await response.body?.cancel();
    throw new RequestError(
      '配信ファイルが処理できるサイズを超えています。',
      422,
    );
  }
  const key = audioKey(id);
  const metadata = {
    httpMetadata: { contentType },
    customMetadata: { audioUrl },
  };
  const reader = response.body?.getReader();
  const buffer = [];
  let buffered = 0;
  let total = 0;
  let upload = null;
  const parts = [];
  try {
    if (reader) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) {
          throw new RequestError(
            '配信ファイルが処理できるサイズを超えています。',
            422,
          );
        }
        buffer.push(value);
        buffered += value.length;
        while (buffered >= chunkBytes) {
          if (!upload) {
            upload = await env.AUDIO.createMultipartUpload(key, metadata);
          }
          const combined = concatBytes(buffer, buffered);
          parts.push(
            await upload.uploadPart(
              parts.length + 1,
              combined.subarray(0, chunkBytes),
            ),
          );
          const rest = combined.slice(chunkBytes);
          buffer.length = 0;
          if (rest.length) buffer.push(rest);
          buffered = rest.length;
        }
      }
    }
    if (!total) throw new RequestError('音声ファイルが空でした。', 502);
    if (!(await shouldCommit())) {
      if (upload) await upload.abort();
      return null;
    }
    if (upload) {
      if (buffered) {
        parts.push(
          await upload.uploadPart(
            parts.length + 1,
            concatBytes(buffer, buffered),
          ),
        );
      }
      await upload.complete(parts);
    } else {
      await env.AUDIO.put(key, concatBytes(buffer, buffered), metadata);
    }
    return { size: total, contentType };
  } catch (error) {
    await Promise.allSettled([reader?.cancel(error), upload?.abort()]);
    throw error;
  }
}

export function readTrimMeta(meta, audioUrl) {
  if (!matchesAudioSource(meta, audioUrl) || meta.customMetadata?.trimmed !== '1')
    return null;
  const trimStartSec = Number(meta.customMetadata.trimStartSec);
  const trimEndSec = Number(meta.customMetadata.trimEndSec);
  const contentStart = Number(meta.customMetadata.contentStart);
  const contentEnd = Number(meta.customMetadata.contentEnd);
  if (
    !Number.isFinite(trimStartSec) ||
    !Number.isFinite(trimEndSec) ||
    trimEndSec <= trimStartSec ||
    !Number.isInteger(contentStart) ||
    !Number.isInteger(contentEnd) ||
    contentStart < 0 ||
    contentEnd < contentStart
  )
    return null;
  return {
    trimStartSec,
    trimEndSec,
    contentStart,
    contentEnd,
    duration: Math.round(trimEndSec - trimStartSec),
  };
}

export async function trimCachedAudio(
  env,
  id,
  audioUrl,
  startSec,
  endSec,
  {
    contentRange = { start: 0, end: 0 },
    shouldCommit = async () => true,
    maxBytes = maxTrimBytes,
    trimOptions,
  } = {},
) {
  if (!env?.AUDIO) return null;
  const key = audioKey(id);
  const meta = await env.AUDIO.head(key);
  if (!matchesAudioSource(meta, audioUrl)) return null;
  const existing = readTrimMeta(meta, audioUrl);
  if (existing) return existing;
  if (meta.size > maxBytes) return null;
  const object = await env.AUDIO.get(key);
  if (!matchesAudioSource(object, audioUrl)) {
    await object?.body?.cancel();
    return null;
  }
  const existingOnGet = readTrimMeta(object, audioUrl);
  if (existingOnGet) {
    await object.body?.cancel();
    return existingOnGet;
  }
  if (object.size > maxBytes) {
    await object.body?.cancel();
    return null;
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  const range = findMp3TrimRange(bytes, startSec, endSec, trimOptions);
  if (!range) return null;
  if (!(await shouldCommit())) return null;
  await env.AUDIO.put(key, bytes.subarray(range.startByte, range.endByte), {
    httpMetadata: { contentType: 'audio/mpeg' },
    customMetadata: {
      audioUrl,
      trimmed: '1',
      trimStartSec: String(range.trimStartSec),
      trimEndSec: String(range.trimEndSec),
      contentStart: String(contentRange.start),
      contentEnd: String(contentRange.end),
    },
  });
  return {
    trimStartSec: range.trimStartSec,
    trimEndSec: range.trimEndSec,
    contentStart: contentRange.start,
    contentEnd: contentRange.end,
    duration: Math.round(range.trimEndSec - range.trimStartSec),
  };
}

function fallback(audioUrl) {
  return new Response(null, {
    status: 302,
    headers: { Location: audioUrl, 'Cache-Control': 'private, no-store' },
  });
}

function audioHeaders(meta) {
  const headers = new Headers({
    'Content-Type': meta.httpMetadata?.contentType || 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (meta.httpEtag) headers.set('ETag', meta.httpEtag);
  return headers;
}

function fullResponse(object) {
  const headers = audioHeaders(object);
  headers.set('Content-Length', String(object.size));
  return new Response(object.body, { status: 200, headers });
}

export async function serveAudio(request, env, id) {
  const row = await env.DB.prepare('SELECT audio_url FROM episodes WHERE id=?')
    .bind(id)
    .first();
  if (!row) throw new RequestError('エピソードが見つかりません。', 404);
  if (!env.AUDIO) return fallback(row.audio_url);
  const key = audioKey(id);
  if (request.method === 'HEAD') {
    const meta = await env.AUDIO.head(key);
    if (!matchesAudioSource(meta, row.audio_url)) return fallback(row.audio_url);
    const headers = audioHeaders(meta);
    headers.set('Content-Length', String(meta.size));
    return new Response(null, { status: 200, headers });
  }
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) {
    const object = await env.AUDIO.get(key);
    if (!matchesAudioSource(object, row.audio_url)) {
      await object?.body?.cancel();
      return fallback(row.audio_url);
    }
    return fullResponse(object);
  }
  const ifRange = request.headers.get('if-range')?.trim();
  let meta = await env.AUDIO.head(key);
  if (!matchesAudioSource(meta, row.audio_url)) return fallback(row.audio_url);
  if (ifRange && ifRange !== meta.httpEtag) {
    const object = await env.AUDIO.get(key);
    if (!matchesAudioSource(object, row.audio_url)) {
      await object?.body?.cancel();
      return fallback(row.audio_url);
    }
    return fullResponse(object);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const range = parseByteRange(rangeHeader, meta.size);
    if (range === 'unsatisfiable') {
      const headers = audioHeaders(meta);
      headers.set('Content-Range', 'bytes */' + meta.size);
      return new Response(null, { status: 416, headers });
    }
    const object = range
      ? await env.AUDIO.get(key, {
          range: { offset: range.offset, length: range.length },
        })
      : await env.AUDIO.get(key);
    if (!matchesAudioSource(object, row.audio_url)) {
      await object?.body?.cancel();
      return fallback(row.audio_url);
    }
    if (!range) return fullResponse(object);
    const changed =
      object.size !== meta.size ||
      (meta.httpEtag && object.httpEtag && object.httpEtag !== meta.httpEtag);
    if (!changed) {
      const headers = audioHeaders(object);
      headers.set(
        'Content-Range',
        `bytes ${range.offset}-${range.end}/${object.size}`,
      );
      headers.set('Content-Length', String(range.length));
      return new Response(object.body, { status: 206, headers });
    }
    await object.body?.cancel();
    meta = {
      size: object.size,
      httpEtag: object.httpEtag,
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
    };
  }
  return fallback(row.audio_url);
}
