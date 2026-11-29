import { download, RequestError } from './net.js';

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

// MPEG Layer III frame boundaries keep large MP3 downloads independently decodable.
// Durations are accumulated from sample counts, including for variable bitrate files.
export function mp3Frames(bytes, last) {
  let p = 0;
  if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    p = 10;
    for (let i = 6, size = 0; i < 10; i++) {
      size = size * 128 + (bytes[i] & 127);
      if (i === 9) p += size;
    }
    if (bytes[5] & 16) p += 10;
  }
  const start = p;
  let duration = 0;
  while (p + 4 <= bytes.length) {
    const [a, b, c] = bytes.subarray(p, p + 3);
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
      break;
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
    if (p + length > bytes.length) break;
    duration += (high ? 1152 : 576) / frequency;
    p += length;
  }
  if (p === start || (!last && bytes.length - p > 2000))
    throw new RequestError(
      'この長尺音声の分割形式には対応していません。時刻付き文字起こしのある回を選んでください。',
      422,
    );
  return { data: bytes.subarray(start, p), duration, consumed: p };
}
const chunkSize = 4 * 1024 * 1024;
export async function audioPart(ep, env, offset, time) {
  const result = await download(ep.audio_url, {
    headers: { Range: 'bytes=' + offset + '-' + (offset + chunkSize - 1) },
    limit: 12 * 1024 * 1024,
    format: 'bytes',
    withHeaders: true,
  });
  const range = result.headers
    .get('content-range')
    ?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (
    result.status === 206 &&
    (!range ||
      Number(range[1]) !== offset ||
      Number(range[2]) - offset + 1 !== result.data.length)
  )
    throw new RequestError('配信元の部分取得が中断されました。', 502);
  if (offset > 0 && !range)
    throw new RequestError('配信元で長尺音声を部分取得できません。', 422);
  const last = !range || Number(range[2]) + 1 >= Number(range[3]);
  const part =
    last && !offset
      ? { data: result.data, duration: 0, consumed: result.data.length }
      : mp3Frames(result.data, last);
  const transcription = await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
    audio: part.data.toBase64(),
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
