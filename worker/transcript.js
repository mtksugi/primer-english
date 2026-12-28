import { RequestError } from './net.js';
import { audioKey } from './audio.js';

import { plainText } from './text.js';
function timestamp(raw) {
  return raw
    .replace(',', '.')
    .split(':')
    .reduce((n, v) => n * 60 + Number(v), 0);
}
export function cleanSegments(rows, duration) {
  const ordered = rows
    .map((r) => ({
      start: Number(r.start ?? r.startTime),
      end: Number(r.end ?? r.endTime),
      text: plainText(r.text ?? r.body),
    }))
    .filter((r) => Number.isFinite(r.start) && r.start >= 0 && r.text)
    .sort((a, b) => a.start - b.start);
  return ordered.map((r, i) => ({
    ...r,
    end:
      Number.isFinite(r.end) && r.end > r.start
        ? r.end
        : Math.max(
            r.start + 0.1,
            ordered[i + 1]?.start ?? duration ?? r.start + 2,
          ),
  }));
}

// 音声認識や番組側の区切りは文の途中でも切れるため、文の終わりまで1行につなげる。
// 句読点のない文字起こしや広告の切れ目で行が長くならないよう、長さと間隔に上限を置く。
const sentenceEnd = /[.!?…]["'”’)\]]*$/;
const maxRowSec = 15;
const maxGapSec = 1.5;
export function joinSentences(rows) {
  const joined = [];
  for (const row of rows) {
    const last = joined.at(-1);
    if (
      last &&
      !sentenceEnd.test(last.text) &&
      row.start - last.end <= maxGapSec &&
      Math.max(last.end, row.end) - last.start <= maxRowSec
    ) {
      last.text += ' ' + row.text;
      last.end = Math.max(last.end, row.end);
    } else joined.push({ ...row });
  }
  return joined;
}

export function parseTranscript(raw, duration) {
  let rows = [];
  if (/^\s*[\[{]/.test(raw)) {
    const data = JSON.parse(raw);
    rows = Array.isArray(data) ? data : data.segments || [];
  } else if (raw.includes('class="ts-segment"')) {
    const pattern =
      /<span class="ts-timestamp">[\s\S]*?\(([\d:]+)\)[\s\S]*?<span class="ts-text">([\s\S]*?)<\/span>/g;
    rows = Array.from(raw.matchAll(pattern), (m) => ({
      start: timestamp(m[1]),
      text: m[2],
    }));
  } else {
    for (const block of raw.replace(/\r/g, '').split(/\n\s*\n/)) {
      const match = block.match(
        /(?:^|\n)([\d:]+[.,]\d+)\s+-->\s+([\d:]+[.,]\d+)[^\n]*\n([\s\S]+)/,
      );
      if (match)
        rows.push({
          start: timestamp(match[1]),
          end: timestamp(match[2]),
          text: match[3],
        });
    }
  }
  return cleanSegments(rows, duration);
}

export function id3v2Size(bytes) {
  if (
    bytes.length < 10 ||
    bytes[0] !== 73 ||
    bytes[1] !== 68 ||
    bytes[2] !== 51 ||
    bytes[3] === 255 ||
    bytes[4] === 255 ||
    ((bytes[6] | bytes[7] | bytes[8] | bytes[9]) & 128)
  )
    return 0;
  const size =
    ((bytes[6] & 127) << 21) |
    ((bytes[7] & 127) << 14) |
    ((bytes[8] & 127) << 7) |
    (bytes[9] & 127);
  return 10 + size + (bytes[5] & 16 ? 10 : 0);
}

export function mp3Frame(bytes, p) {
  if (p + 4 > bytes.length) return null;
  const [a, b, c] = [bytes[p], bytes[p + 1], bytes[p + 2]];
  const version = (b >> 3) & 3,
    layer = (b >> 1) & 3,
    rate = (c >> 2) & 3,
    index = c >> 4;
  if (
    a !== 255 ||
    (b & 224) !== 224 ||
    version === 1 ||
    layer !== 1 ||
    rate === 3 ||
    index === 0 ||
    index === 15
  )
    return null;
  const high = version === 3;
  const bitrate = (
    high
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  )[index];
  const frequency =
    [44100, 48000, 32000][rate] / (high ? 1 : version === 2 ? 2 : 4);
  const length =
    Math.floor(((high ? 144000 : 72000) * bitrate) / frequency) +
    ((c >> 1) & 1);
  if (p + length > bytes.length) return null;
  return {
    length,
    seconds: (high ? 1152 : 576) / frequency,
    bitrate,
    frequency,
  };
}

// Skip files carrying VBR or LAME Info headers, whose embedded frame/byte counts
// would become stale if leading or trailing frames are sliced off.
function hasVbrHeader(frameBytes) {
  const text = new TextDecoder('latin1').decode(
    frameBytes.subarray(0, Math.min(frameBytes.length, 200)),
  );
  return text.includes('Xing') || text.includes('Info') || text.includes('VBRI');
}

// MPEG Layer III frame boundaries keep large MP3 downloads independently decodable.
// Durations are accumulated from sample counts, including for variable bitrate files.
export function mp3Frames(bytes, last) {
  let p = id3v2Size(bytes);
  const start = p;
  let duration = 0;
  while (p + 4 <= bytes.length) {
    const frame = mp3Frame(bytes, p);
    if (!frame) break;
    duration += frame.seconds;
    p += frame.length;
  }
  if (p === start || (!last && bytes.length - p > 2000))
    throw new RequestError(
      'この長尺音声の分割形式には対応していません。時刻付き文字起こしのある回を選んでください。',
      422,
    );
  return { data: bytes.subarray(start, p), duration, consumed: p };
}

// Safely locate frame-aligned trim bounds for pure CBR MP3 files without VBR headers.
export function findMp3TrimRange(
  bytes,
  startSec,
  endSec,
  { leadIn = 0.25, tailOut = 0.5, minTrim = 3, minKeep = 10 } = {},
) {
  if (!Number.isFinite(startSec) || startSec < 0) return null;
  if (endSec != null && (!Number.isFinite(endSec) || endSec <= startSec))
    return null;
  const firstOffset = id3v2Size(bytes);
  if (firstOffset >= bytes.length) return null;
  let p = firstOffset;
  let duration = 0;
  let bitrate = null;
  let frequency = null;
  let frames = 0;
  const wantStart = startSec > 0 ? Math.max(0, startSec - leadIn) : 0;
  const wantEnd = endSec != null ? endSec + tailOut : Infinity;
  let startByte = firstOffset;
  let trimStartSec = 0;
  let endByte = -1;
  let trimEndSec = 0;
  while (p + 4 <= bytes.length) {
    const frame = mp3Frame(bytes, p);
    if (!frame) break;
    if (frames === 0) {
      if (hasVbrHeader(bytes.subarray(p, p + frame.length))) return null;
      bitrate = frame.bitrate;
      frequency = frame.frequency;
    } else if (frame.bitrate !== bitrate || frame.frequency !== frequency) {
      return null;
    }
    if (duration <= wantStart) {
      startByte = p;
      trimStartSec = duration;
    }
    duration += frame.seconds;
    p += frame.length;
    frames++;
    if (endByte < 0 && duration >= wantEnd) {
      endByte = p;
      trimEndSec = duration;
    }
  }
  const trailing = bytes.length - p;
  const isId3v1 =
    trailing === 128 &&
    bytes[p] === 84 &&
    bytes[p + 1] === 65 &&
    bytes[p + 2] === 71;
  if (!frames || (trailing > 0 && !isId3v1)) return null;
  if (endByte < 0) {
    endByte = p;
    trimEndSec = duration;
  }
  if (
    endByte <= startByte ||
    trimEndSec - trimStartSec < minKeep ||
    (trimStartSec < minTrim && duration - trimEndSec < minTrim)
  )
    return null;
  return {
    startByte,
    endByte,
    trimStartSec,
    trimEndSec,
    totalDuration: duration,
  };
}
function toBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const defaultChunkSize = 4 * 1024 * 1024;
export async function audioPart(
  id,
  totalSize,
  env,
  offset,
  time,
  chunkSize = defaultChunkSize,
) {
  const length = Math.min(chunkSize, totalSize - offset);
  if (length <= 0)
    throw new RequestError(
      '保存済みの音声サイズを確認できませんでした。もう一度お試しください。',
      502,
    );
  const object = await env.AUDIO.get(audioKey(id), {
    range: { offset, length },
  });
  if (!object || object.size !== totalSize) {
    await object?.body?.cancel();
    throw new RequestError(
      '保存済みの音声が見つかりません。もう一度お試しください。',
      502,
    );
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length !== length)
    throw new RequestError(
      '保存済みの音声を読み込めませんでした。もう一度お試しください。',
      502,
    );
  const last = offset + bytes.length >= totalSize;
  const part =
    last && !offset
      ? { data: bytes, duration: 0, consumed: bytes.length }
      : mp3Frames(bytes, last);
  const transcription = await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
    audio: toBase64(part.data),
    language: 'en',
  });
  if (!Array.isArray(transcription.segments))
    throw new Error('音声認識から時刻を取得できませんでした。');
  const rows = cleanSegments(transcription.segments).map((s) => ({
    ...s,
    start: s.start + time,
    end: s.end + time,
  }));
  return {
    rows,
    next: last ? null : offset + part.consumed,
    time: time + part.duration,
  };
}
