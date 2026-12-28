import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { database } from './db.js';
import { joinSentences } from '../worker/transcript.js';

// Workersの実行環境だけにあるモジュールを、テストでは最小の基底クラスに置き換える。
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'cloudflare:workers'
      ? {
          url: 'data:text/javascript,export class WorkflowEntrypoint { constructor(ctx, env) { this.env = env; } }',
          shortCircuit: true,
        }
      : next(specifier, context),
});
const { PrepareEpisode } = await import('../worker/workflow.js');

const row = (start, end, text) => ({ start, end, text });

test('rows are joined until the sentence ends', () => {
  assert.deepEqual(
    joinSentences([
      row(0, 2, 'I think there are lots of things to enjoy,'),
      row(2, 3, 'like hot chocolate.'),
      row(3, 4, 'She said, “Really?”'),
      row(4, 5, 'Yes!'),
      row(5, 6, 'Good'),
    ]),
    [
      row(0, 3, 'I think there are lots of things to enjoy, like hot chocolate.'),
      row(3, 4, 'She said, “Really?”'),
      row(4, 5, 'Yes!'),
      row(5, 6, 'Good'),
    ],
  );
});

test('a transcript without punctuation, a long speech and a break keep rows short', () => {
  const unpunctuated = Array.from({ length: 10 }, (_, i) => row(i * 4, i * 4 + 4, 'word' + i));
  const joined = joinSentences(unpunctuated);
  assert.ok(joined.every((r) => r.end - r.start <= 15));
  assert.equal(joined.map((r) => r.text).join(' '), unpunctuated.map((r) => r.text).join(' '));

  const speech = [row(0, 40, 'a long speech,'), row(40, 42, 'and more.')];
  assert.deepEqual(joinSentences(speech), speech);

  // どちらも合計は15秒以内で、間の長さだけが違う。
  const afterBreak = [row(0, 2, 'And now'), row(3.6, 5, 'an advert.')];
  assert.deepEqual(joinSentences(afterBreak), afterBreak);
  assert.deepEqual(joinSentences([row(0, 2, 'And now'), row(3.5, 5, 'a pause.')]), [
    row(0, 5, 'And now a pause.'),
  ]);
});

test('overlapping rows keep the latest end and the input is left untouched', () => {
  const rows = [row(0, 5, 'One,'), row(1, 3, 'two.')];
  const before = structuredClone(rows);
  assert.deepEqual(joinSentences(rows), [row(0, 5, 'One, two.')]);
  assert.deepEqual(rows, before);
});

// 番組が公開した文字起こしと音声認識のどちらから作っても、保存・予習生成・ジャンプが同じ区切りを使う。
const spoken = [
  row(1, 3, 'We enjoy winter,'),
  row(3, 5, 'like hot chocolate.'),
  row(5, 7, 'It is cold.'),
];
async function prepare(t, { transcriptUrl = null, segments = null } = {}) {
  const DB = database();
  await DB.prepare("INSERT INTO shows VALUES('s','url','title',1)").run();
  await DB.prepare(
    `INSERT INTO episodes(id,show_id,guid,title,description,published,audio_url,transcript_url,segments,status,job)
     VALUES('e','s','g','t','','','https://example.com/a.mp3',?,?,'working','job')`,
  )
    .bind(transcriptUrl, segments && JSON.stringify(segments))
    .run();
  let input;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/t.json')) return Response.json({ segments: spoken });
    if (String(url).endsWith('/a.mp3'))
      return new Response(new Uint8Array(8), { headers: { 'content-type': 'audio/mpeg' } });
    input = JSON.parse(JSON.parse(options.body).input);
    const segment = input.findIndex(([, text]) => text.includes('hot chocolate'));
    const primer = {
      summary_ja: '話題',
      background_ja: '背景',
      content_start_segment: 0,
      content_end_segment: input.length - 1,
      outline: [{ segment: 0, title_ja: '章', title_en: 'Chapter' }],
      vocabulary: [
        { segment, term: 'hot chocolate', meaning_ja: 'ココア', example_en: 'like hot chocolate' },
      ],
    };
    return Response.json({
      status: 'completed',
      output: [{ content: [{ type: 'output_text', text: JSON.stringify(primer) }] }],
    });
  });
  const stored = new Map();
  const env = {
    DB,
    PRIMER_PROVIDER: 'openai',
    OPENAI_API_KEY: 'test',
    OPENAI_MODEL: 'test',
    AUDIO: {
      put: async (key, bytes, meta) => stored.set(key, { bytes, meta }),
      head: async (key) => stored.get(key)?.meta ?? null,
      get: async (key) => {
        const { bytes } = stored.get(key);
        return { size: bytes.length, arrayBuffer: async () => bytes.buffer };
      },
    },
    AI: { run: async () => ({ segments: spoken }) },
  };
  await new PrepareEpisode({}, env).run(
    { payload: { episode: 'e' }, instanceId: 'job' },
    { do: (_name, _options, work) => work() },
  );
  const saved = await DB.prepare('SELECT status,segments,primer FROM episodes').first();
  return {
    status: saved.status,
    input,
    segments: JSON.parse(saved.segments),
    primer: JSON.parse(saved.primer),
  };
}
for (const [name, options] of [
  ['publisher transcript', { transcriptUrl: 'https://example.com/t.json' }],
  ['speech recognition', {}],
])
  test(`${name}: saved rows, primer input and expression jumps share whole sentences`, async (t) => {
    const { status, input, segments, primer } = await prepare(t, options);
    assert.equal(status, 'ready');
    assert.deepEqual(segments, [
      row(1, 5, 'We enjoy winter, like hot chocolate.'),
      row(5, 7, 'It is cold.'),
    ]);
    assert.deepEqual(input, segments.map((s, i) => [i, s.text]));
    assert.equal(primer.vocabulary[0].start_sec, 1);
  });

test('a transcript saved before this rule is reused as it is', async (t) => {
  const { segments, primer } = await prepare(t, { segments: spoken });
  assert.deepEqual(segments, spoken);
  assert.equal(primer.vocabulary[0].start_sec, 3);
});
