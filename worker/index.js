export { PrepareEpisode } from './workflow.js';
import { allowed } from './access.js';
import { api } from './api.js';
import { RequestError } from './net.js';

export { api };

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
      return result instanceof Response
        ? result
        : Response.json(result, { headers });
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
