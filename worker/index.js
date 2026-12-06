export { PrepareEpisode } from './workflow.js';
import { startPreparation, reconcile } from './jobs.js';
import { allowed } from './access.js';
import { suggestions, syncFeed, showPage, episodePage, reviewPage } from './library.js';
import { serveAudio } from './audio.js';
import { RequestError } from './net.js';

export async function api(request, env) {
  const url = new URL(request.url);
  const [, area, resource, id, action, ...tail] = url.pathname.split('/');
  if (area !== 'api' || tail.length)
    throw new RequestError('見つかりません。', 404);
  const post = request.method === 'POST';
  const isAudio =
    resource === 'episodes' && id && action === 'audio' && !post;
  if (
    post &&
    (request.headers.get('origin') !== url.origin ||
      !request.headers.get('content-type')?.startsWith('application/json'))
  )
    throw new RequestError('操作元を確認できません。', 403);
  if (
    !post &&
    request.method !== 'GET' &&
    !(isAudio && request.method === 'HEAD')
  )
    throw new RequestError('未対応の操作です。', 405);
  if (isAudio) return serveAudio(request, env, id);
  if (resource === 'review' && !id && !action && !post)
    return reviewPage(env.DB, url.searchParams.get('page') ?? '1', url.searchParams.get('after'));
  if (resource === 'shows') {
    if (!id) {
      if (post) return syncFeed(env.DB, (await request.json()).url, fetch, env.AUDIO);
      const { results: shows } = await env.DB.prepare(
        'SELECT s.*,count(e.id) count FROM shows s LEFT JOIN episodes e ON e.show_id=s.id GROUP BY s.id ORDER BY s.rowid',
      ).all();
      return { shows, suggestions };
    }
    if (!post && !action) return showPage(env.DB, id);
    if (post && action === 'refresh') {
      const show = await env.DB.prepare('SELECT feed_url FROM shows WHERE id=?')
        .bind(id)
        .first();
      if (!show) throw new RequestError('番組が見つかりません。', 404);
      return syncFeed(env.DB, show.feed_url, fetch, env.AUDIO);
    }
  }
  if (resource === 'episodes' && id && post && action === 'prepare')
    return startPreparation(env, id);
  if (resource === 'episodes' && id && !action && !post) {
    await reconcile(env, id);
    return episodePage(env.DB, id, env);
  }
  throw new RequestError('見つかりません。', 404);
}

export default {
  async fetch(request, env) {
    if (!(await allowed(request, env)))
      return new Response('Cloudflare Access にサインインしてください。', {
        status: 403,
        headers: { 'Cache-Control': 'no-store' },
      });
    if (!new URL(request.url).pathname.startsWith('/api/'))
      return env.ASSETS.fetch(request);
    const headers = { 'Cache-Control': 'private, no-store' };
    try {
      const result = await api(request, env);
      return result instanceof Response ? result : Response.json(result, { headers });
    } catch (error) {
      if (!(error instanceof RequestError))
        console.error(error.name, error.message?.slice(0, 200));
      return Response.json(
        {
          error:
            error instanceof RequestError
              ? error.message
              : '処理に失敗しました。時間をおいて再試行してください。',
        },
        { status: error.status || 500, headers },
      );
    }
  },
};
