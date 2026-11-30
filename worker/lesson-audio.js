import { download, RequestError } from './net.js';

// The BBC's RSS enclosure can insert ads independently on each download. The
// episode's own Learning English page also publishes a fixed teaching MP3.
function lessonPage(episode) {
  if (!episode.audio_url.startsWith('https://open.live.bbc.co.uk/')) return null;
  const date = episode.published?.slice(2, 10).replaceAll('-', '');
  if (!date) return null;
  const pages = episode.description.matchAll(/https:\/\/www\.bbc\.co\.uk\/learningenglish\/(?:english\/)?features\/(?:6-minute-english(?:_\d{4})?\/ep-|real-easy-english\/)(\d{6})(?=$|[\s/?#"'<>.,)])/gi);
  return Array.from(pages).find(match => match[1] === date);
}

function lessonDownload(html, date) {
  const links = html.matchAll(/\bhref\s*=\s*["'](https:\/\/downloads\.bbc\.co\.uk\/learningenglish\/[\w./%-]+\.mp3)["']/gi);
  const files = new Set();
  for (const [, url] of links) {
    if (new URL(url).pathname.split('/').pop().startsWith(date + '_')) files.add(url);
  }
  return files.size === 1 ? [...files][0] : null;
}

export async function episodeAudio(db, episode, { preparing = false, fetcher = fetch } = {}) {
  if (episode.study_audio_url) return episode.study_audio_url;
  // Existing captions may come from a different edit. Keep their original source
  // unless their timing has been verified against the teaching recording.
  if (episode.segments || episode.primer) return episode.audio_url;
  const page = lessonPage(episode);
  if (!page) return episode.audio_url;

  let fixed;
  try {
    const html = await download(page[0], { limit: 2 * 1024 * 1024, optional: true, fetcher });
    fixed = html && lessonDownload(html, page[1]);
    if (fixed) {
      const headers = await download(fixed, {
        headers: { Range: 'bytes=0-0' }, format: 'headers', optional: true, fetcher,
      });
      if (!/^(audio\/|application\/octet-stream\b)/i.test(headers?.get('content-type') || ''))
        fixed = null;
    }
  } catch {
    // Listening remains available during a publisher outage. A preparation can
    // retry later instead of binding new captions to an unverified timeline.
    if (preparing) throw new RequestError('BBCの教材を取得できません。時間をおいて予習を再試行してください。', 502);
    return episode.audio_url;
  }
  if (!fixed && !preparing) return episode.audio_url;

  const saved = await db.prepare(
    'UPDATE episodes SET study_audio_url=COALESCE(study_audio_url,?) WHERE id=? AND audio_url=? RETURNING study_audio_url',
  ).bind(fixed || episode.audio_url, episode.id, episode.audio_url).first();
  return saved?.study_audio_url || episode.audio_url;
}
