import { WorkflowEntrypoint } from 'cloudflare:workers';
import { episodeAudio } from './lesson-audio.js';
import { download } from './net.js';
import { parseTranscript, audioPart } from './transcript.js';
import { makePrimer } from './primer.js';
const options = {
  retries: { limit: 1, delay: '3 seconds', backoff: 'exponential' },
  timeout: '4 minutes',
};
export class PrepareEpisode extends WorkflowEntrypoint {
  async run(event, step) {
    const id = event.payload.episode,
      job = event.instanceId;
    const db = this.env.DB;
    const current = () =>
      db
        .prepare('SELECT * FROM episodes WHERE id=? AND job=?')
        .bind(id, job)
        .first();
    const save = async (rows) => {
      if (!rows.length) throw new Error('発話を取得できませんでした。');
      await db
        .prepare('UPDATE episodes SET segments=? WHERE id=? AND job=?')
        .bind(JSON.stringify(rows), id, job)
        .run();
    };
    try {
      const source = await step.do(
        'Check transcript cache',
        options,
        async () => {
          const ep = await current();
          if (!ep) return { stale: true };
          const audio = await episodeAudio(db, ep, { preparing: true });
          return {
            cached: !!ep.segments,
            audio_url: audio,
            transcript_url: audio === ep.audio_url ? ep.transcript_url : null,
            duration: ep.duration,
          };
        },
      );
      if (source.stale) return;
      let cached = source.cached;
      if (!cached && source.transcript_url) {
        cached = await step.do(
          'Read publisher transcript',
          options,
          async () => {
            let rows;
            try {
              rows = parseTranscript(
                await download(source.transcript_url, {
                  limit: 5 * 1024 * 1024,
                }),
                source.duration,
              );
            } catch {
              return false;
            }
            if (!rows.length) return false;
            await save(rows);
            return true;
          },
        );
      }
      if (!cached) {
        const segments = [];
        let offset = 0,
          time = 0;
        do {
          const part = await step.do(
            'Transcribe audio at ' + offset,
            options,
            async () => {
              if (!(await current())) return null;
              return audioPart(source, this.env, offset, time);
            },
          );
          if (!part) return;
          for (const s of part.rows) segments.push(s);
          offset = part.next;
          time = part.time;
        } while (offset !== null);
        await step.do('Store timed English', options, () => save(segments));
      }
      await step.do('Generate and save Japanese primer', options, async () => {
        const ep = await current();
        if (!ep || ep.status === 'ready') return;
        const primer = await makePrimer(this.env, JSON.parse(ep.segments));
        await db
          .prepare(
            "UPDATE episodes SET primer=?,status='ready',error=NULL WHERE id=? AND job=?",
          )
          .bind(JSON.stringify(primer), id, job)
          .run();
      });
    } catch (error) {
      await step.do('Record failure', options, async () => {
        const message =
          error.message?.replace(/https?:\/\/\S+/g, '配信元').slice(0, 240) ||
          '処理に失敗しました。';
        await db
          .prepare(
            "UPDATE episodes SET status='failed',error=? WHERE id=? AND job=? AND status='working'",
          )
          .bind(message, id, job)
          .run();
      });
      throw error;
    }
  }
}
