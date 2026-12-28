import { WorkflowEntrypoint } from 'cloudflare:workers';
import { download } from './net.js';
import { audioKey, cacheAudio, readTrimMeta, trimCachedAudio } from './audio.js';
import { parseTranscript, joinSentences, audioPart } from './transcript.js';
import { makePrimer, sliceSegments, trimPrimerData } from './primer.js';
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
        .bind(JSON.stringify(joinSentences(rows)), id, job)
        .run();
    };
    try {
      const source = await step.do(
        'Check transcript cache',
        options,
        async () => {
          const ep = await current();
          if (!ep) return { stale: true };
          return {
            cached: !!ep.segments,
            audio_url: ep.audio_url,
            transcript_url: ep.transcript_url,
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
        const audio = await step.do('Cache episode audio', options, async () => {
          if (!(await current())) return null;
          return cacheAudio(this.env, id, source.audio_url, {
            shouldCommit: async () => Boolean(await current()),
          });
        });
        if (!audio) return;
        const segments = [];
        let offset = 0,
          time = 0;
        do {
          const part = await step.do(
            'Transcribe audio at ' + offset,
            options,
            async () => {
              if (!(await current())) return null;
              return audioPart(id, audio.size, this.env, offset, time);
            },
          );
          if (!part) return;
          for (const s of part.rows) segments.push(s);
          offset = part.next;
          time = part.time;
        } while (offset !== null);
        await step.do('Store timed English', options, () => save(segments));
      }
      const generated = await step.do('Generate Japanese primer', options, async () => {
        const ep = await current();
        if (!ep || ep.status === 'ready') return null;
        const rawSegments = JSON.parse(ep.segments);
        // If a previous attempt already trimmed R2 before failing to commit D1,
        // align segments to that trimmed R2 audio before generating the primer.
        const priorTrim = this.env.AUDIO
          ? readTrimMeta(await this.env.AUDIO.head(audioKey(id)), ep.audio_url)
          : null;
        if (priorTrim && priorTrim.contentEnd < rawSegments.length) {
          const alignedSegments = sliceSegments(
            rawSegments,
            { start: priorTrim.contentStart, end: priorTrim.contentEnd },
            priorTrim.trimStartSec,
          );
          const { primer } = await makePrimer(this.env, alignedSegments);
          return {
            primer,
            alreadyTrimmed: true,
            segments: alignedSegments,
            duration: priorTrim.duration,
          };
        }
        const { primer, contentRange } = await makePrimer(this.env, rawSegments);
        return { primer, alreadyTrimmed: false, contentRange };
      });
      if (!generated) return;
      await step.do('Save Japanese primer', options, async () => {
        const ep = await current();
        if (!ep || ep.status === 'ready') return;
        let finalSegments = generated.alreadyTrimmed
          ? generated.segments
          : JSON.parse(ep.segments);
        let finalPrimer = generated.primer;
        let finalDuration = generated.alreadyTrimmed
          ? generated.duration
          : ep.duration;
        if (
          !generated.alreadyTrimmed &&
          (generated.contentRange.start > 0 ||
            generated.contentRange.end < finalSegments.length - 1)
        ) {
          const startSec =
            generated.contentRange.start > 0
              ? finalSegments[generated.contentRange.start].start
              : 0;
          const endSec =
            generated.contentRange.end < finalSegments.length - 1
              ? finalSegments[generated.contentRange.end].end
              : null;
          const trimmed = await trimCachedAudio(
            this.env,
            id,
            ep.audio_url,
            startSec,
            endSec,
            {
              contentRange: generated.contentRange,
              shouldCommit: async () => Boolean(await current()),
            },
          );
          if (trimmed) {
            ({ segments: finalSegments, primer: finalPrimer } = trimPrimerData(
              finalPrimer,
              finalSegments,
              { start: trimmed.contentStart, end: trimmed.contentEnd },
              trimmed.trimStartSec,
            ));
            finalDuration = trimmed.duration;
          }
        }
        await db
          .prepare(
            "UPDATE episodes SET segments=?,primer=?,duration=?,status='ready',error=NULL WHERE id=? AND job=?",
          )
          .bind(
            JSON.stringify(finalSegments),
            JSON.stringify(finalPrimer),
            finalDuration,
            id,
            job,
          )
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
