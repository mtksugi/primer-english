import { highlightedLimit } from '../web/vocabulary.js';
import { plainText, audibleExpressions } from './text.js';
import { XMLParser } from 'fast-xml-parser';
import { download, publicUrl, RequestError } from './net.js';
import { audioKey, matchesAudioSource } from './audio.js';

export const suggestions = [
  {
    title: '6 Minute English',
    url: 'https://podcasts.files.bbci.co.uk/p02pc9tn.rss',
  },
  {
    title: 'Learning Easy English',
    url: 'https://podcasts.files.bbci.co.uk/p0hsrwv5.rss',
  },
  { title: 'Lex Fridman Podcast', url: 'https://lexfridman.com/feed/podcast/' },
];
const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  trimValues: true,
});
const array = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const value = (node) =>
  String(node?.['#text'] ?? (typeof node === 'string' ? node : ''));
function safeUrl(raw, base) {
  if (!raw) return null;
  try {
    return publicUrl(raw, base);
  } catch {
    return null;
  }
}
function plain(node) {
  return plainText(value(node));
}
export function seconds(value) {
  if (!value || !/^\d+(?::\d{1,2}){0,2}$/.test(value)) return null;
  return String(value)
    .split(':')
    .reduce((n, v) => n * 60 + Number(v), 0);
}
export function parseFeed(xml, base) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new RequestError('この形式のRSSには対応していません。');
  const channel = parser.parse(xml)?.rss?.channel;
  if (!channel)
    throw new RequestError('PodcastのRSSフィードを指定してください。');
  const items = [];
  for (const e of array(channel.item)) {
    const enclosure = array(e.enclosure).find(
      (n) =>
        !n['@_type'] ||
        /^(audio\/|application\/octet-stream)/i.test(n['@_type']),
    );
    const audio = safeUrl(enclosure?.['@_url'], base);
    if (!audio || !plain(e.title)) continue;
    const transcripts = array(e['podcast:transcript']);
    const timed = transcripts.find((t) =>
      /vtt|srt|subrip|json/i.test(t['@_type'] || t['@_url']),
    );
    const lexTranscript =
      new URL(base).hostname === 'lexfridman.com'
        ? value(e.description).match(
            /href=["'](https:\/\/lexfridman\.com\/[a-z0-9-]+-transcript\/?)(?:["'])/i,
          )?.[1]
        : null;
    const date = Date.parse(value(e.pubDate));
    items.push({
      guid: value(e.guid) || audio,
      title: plain(e.title),
      audio,
      description: plain(
        e.description || e['itunes:summary'] || e['content:encoded'],
      ).slice(0, 3500),
      published: Number.isFinite(date) ? new Date(date).toISOString() : '',
      duration: seconds(value(e['itunes:duration'])),
      transcript: safeUrl(timed?.['@_url'] || lexTranscript, base),
      page: safeUrl(value(e.link), base),
    });
  }
  if (!items.length)
    throw new RequestError('再生できる音声がRSSに見つかりません。');
  return { title: plain(channel.title) || new URL(base).hostname, items };
}
export async function syncFeed(db, input, fetcher = fetch, audio = null) {
  const url = publicUrl(input);
  const { title, items } = parseFeed(
    await download(url, { limit: 12 * 1024 * 1024, fetcher }),
    url,
  );
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url)),
  );
  const id = Array.from(hash.slice(0, 12), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('');
  const staleAudioIds = [];
  if (audio) {
    const incoming = new Map(items.map((item) => [item.guid, item.audio]));
    const { results: existing } = await db
      .prepare('SELECT id,guid,audio_url FROM episodes WHERE show_id=?')
      .bind(id)
      .all();
    for (const row of existing) {
      const next = incoming.get(row.guid);
      if (next && next !== row.audio_url) staleAudioIds.push(row.id);
    }
  }
  const batch = [
    db
      .prepare(
        'INSERT INTO shows VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,updated_at=excluded.updated_at',
      )
      .bind(id, url, title, Date.now()),
  ];
  const invalidate = ['job', 'error', 'primer', 'segments', 'status']
    .map((column) => {
      const reset = column === 'status' ? "'new'" : 'NULL';
      return (
        column +
        '=CASE WHEN episodes.audio_url<>excluded.audio_url THEN ' +
        reset +
        ' ELSE episodes.' +
        column +
        ' END'
      );
    })
    .join(',');
  for (let i = 0; i < items.length; i += 40) {
    batch.push(
      db
        .prepare(
          `INSERT INTO episodes(show_id,guid,title,description,published,duration,audio_url,transcript_url,page_url)
      SELECT ?,value->>'guid',value->>'title',value->>'description',value->>'published',value->>'duration',value->>'audio',value->>'transcript',value->>'page'
      FROM json_each(?) WHERE true ON CONFLICT(show_id,guid) DO UPDATE SET
      title=excluded.title,description=excluded.description,published=excluded.published,
      duration=CASE WHEN episodes.audio_url<>excluded.audio_url OR episodes.status<>'ready' THEN excluded.duration ELSE COALESCE(episodes.duration,excluded.duration) END,
      audio_url=excluded.audio_url,transcript_url=excluded.transcript_url,page_url=excluded.page_url,${invalidate}`,
        )
        .bind(id, JSON.stringify(items.slice(i, i + 40))),
    );
  }
  await db.batch(batch);
  if (audio && staleAudioIds.length) {
    await Promise.allSettled(
      staleAudioIds.map((episodeId) => audio.delete(audioKey(episodeId))),
    );
  }
  return { id };
}
export async function showPage(db, id) {
  const show = await db
    .prepare('SELECT * FROM shows WHERE id=?')
    .bind(id)
    .first();
  if (!show) throw new RequestError('番組が見つかりません。', 404);
  const { results: episodes } = await db
    .prepare(
      'SELECT id,title,substr(description,1,240) description,published,duration,status,play_count FROM episodes WHERE show_id=? ORDER BY published DESC,rowid',
    )
    .bind(id)
    .all();
  return { show, episodes };
}
export async function recordPlay(db, id) {
  const row = await db
    .prepare(
      'UPDATE episodes SET play_count = play_count + 1 WHERE id=? RETURNING play_count',
    )
    .bind(id)
    .first();
  if (!row) throw new RequestError('エピソードが見つかりません。', 404);
  return { play_count: row.play_count };
}
export async function episodePage(db, id, env = null) {
  const row = await db
    .prepare(
      'SELECT e.*,s.title show_title FROM episodes e JOIN shows s ON s.id=e.show_id WHERE e.id=?',
    )
    .bind(id)
    .first();
  if (!row) throw new RequestError('エピソードが見つかりません。', 404);
  const { primer, segments, job, guid, ...episode } = row;
  if (episode.status === 'ready' && env?.AUDIO) {
    try {
      const meta = await env.AUDIO.head(audioKey(id));
      if (matchesAudioSource(meta, episode.audio_url))
        episode.audio_url = '/api/episodes/' + encodeURIComponent(id) + '/audio';
    } catch {
      /* Fall back to the RSS audio URL when R2 is temporarily unreachable. */
    }
  }
  const transcript = JSON.parse(segments) || [];
  const study = JSON.parse(primer);
  if (Array.isArray(study?.vocabulary))
    study.vocabulary = audibleExpressions(study.vocabulary, transcript);
  return { episode, primer: study, segments: transcript };
}

// Only fetch transcript segments referenced by vocabulary, even for long episodes.
export async function reviewPage(db, page, after = null) {
  const size = 10;
  if (!/^[1-9]\d{0,6}$/.test(page))
    throw new RequestError('復習のページ番号が正しくありません。', 400);
  // A stable ID cursor lets the alphabetical index collect the whole library
  // without skipping other episodes if a ready primer changes between requests.
  const byId = after !== null;
  if (byId && after !== '' && !/^[a-f0-9]{32}$/.test(after))
    throw new RequestError('復習の続きが見つかりません。', 400);
  const window = byId
    ? 'AND id > ? ORDER BY id LIMIT ?'
    : 'ORDER BY published DESC, id LIMIT ? OFFSET ?';
  const bounds = byId ? [after, size + 1] : [size + 1, (Number(page) - 1) * size];
  const { results } = await db.prepare(`
    WITH page AS MATERIALIZED (
      SELECT id, published FROM episodes
      WHERE status='ready' AND primer IS NOT NULL
      ${window}
    )
    SELECT p.id, p.title, s.title AS show_title, p.primer->'$.vocabulary' AS vocabulary,
      (SELECT json_group_array(json(seg.value)) FROM json_each(p.segments) seg
       WHERE seg.value->>'$.start' IN
         (SELECT word.value->>'$.start_sec' FROM json_each(p.primer,'$.vocabulary') word)
      ) AS sources
    FROM page JOIN episodes p ON p.id=page.id JOIN shows s ON s.id=p.show_id
    ORDER BY ${byId ? 'page.id' : 'page.published DESC, page.id'}
  `).bind(...bounds).all();
  const episodes = results.slice(0, size).map(({ vocabulary, sources, ...episode }) => ({
    ...episode,
    expressions: audibleExpressions(JSON.parse(vocabulary) ?? [], JSON.parse(sources))
      .slice(0, highlightedLimit)
      .map(({ term, meaning_ja }) => ({ term, meaning_ja })),
  })).filter(e => e.expressions.length);
  if (byId) return { episodes, next: results.length > size ? results[size - 1].id : null };
  return { episodes, hasNext: results.length > size };
}
