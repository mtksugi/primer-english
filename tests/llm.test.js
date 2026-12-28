import test from 'node:test';
import assert from 'node:assert/strict';
import { makePrimer } from '../worker/primer.js';

const segments = [
  { start: 0, end: 2, text: 'This is an ad.' },
  { start: 2, end: 9, text: 'A quiet day.' },
];
const raw = {
  summary_ja: '話題',
  background_ja: '背景',
  content_start_segment: 1,
  content_end_segment: 1,
  outline: [{ segment: 1, title_ja: '章', title_en: 'Chapter' }],
  vocabulary: [
    { segment: 1, term: 'quiet', meaning_ja: '静かな', example_en: 'A quiet day' },
  ],
};
const text = JSON.stringify(raw);
const env = {
  OPENAI_API_KEY: 'openai-key',
  OPENAI_MODEL: 'openai-model',
  ANTHROPIC_API_KEY: 'anthropic-key',
  ANTHROPIC_MODEL: 'anthropic-model',
};
const providers = [
  {
    id: 'openai',
    label: 'OpenAI',
    success: {
      status: 'completed',
      output: [
        { type: 'reasoning' },
        { type: 'message', content: [{ type: 'output_text', text }] },
      ],
    },
    unusable: {
      'cut short': {
        status: 'incomplete',
        output: [{ content: [{ type: 'output_text', text }] }],
      },
      refused: {
        status: 'completed',
        output: [{ content: [{ type: 'refusal', refusal: 'no' }] }],
      },
      'broken JSON': {
        status: 'completed',
        output: [{ content: [{ type: 'output_text', text: '{"summary_ja":' }] }],
      },
    },
  },
  {
    id: 'anthropic',
    label: 'Claude',
    success: {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text },
      ],
    },
    unusable: {
      ...Object.fromEntries(
        ['max_tokens', 'refusal', 'schema_enforcement_failed'].map((stop_reason) => [
          stop_reason,
          { stop_reason, content: [{ type: 'text', text }] },
        ]),
      ),
      'empty content': { stop_reason: 'end_turn', content: [] },
      'broken JSON': {
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '{"summary_ja":' }],
      },
    },
  },
];

function stubFetch(t, response) {
  return t.mock.method(globalThis, 'fetch', async () => response).mock;
}
function sentRequest(mock) {
  const [url, options] = mock.calls[0].arguments;
  return {
    url,
    method: options.method,
    headers: options.headers,
    body: JSON.parse(options.body),
  };
}

for (const { id, label, success, unusable } of providers) {
  const selected = { ...env, PRIMER_PROVIDER: id };
  test(`${id}: a completed response becomes the same primer`, async (t) => {
    stubFetch(t, Response.json(success));
    assert.deepEqual(await makePrimer(selected, segments), {
      primer: {
        summary_ja: '話題',
        background_ja: '背景',
        outline: [{ title_ja: '章', title_en: 'Chapter', start_sec: 2 }],
        vocabulary: [
          { term: 'quiet', meaning_ja: '静かな', example_en: 'A quiet day', start_sec: 2 },
        ],
      },
      contentRange: { start: 1, end: 1 },
    });
  });
  test(`${id}: HTTP errors report the provider and status`, async (t) => {
    stubFetch(t, new Response('{}', { status: 429 }));
    await assert.rejects(makePrimer(selected, segments), {
      message: `${label}で予習を生成できませんでした（HTTP 429）。`,
      status: 502,
    });
  });
  test(`${id}: unusable responses are never saved as a primer`, async (t) => {
    for (const [reason, data] of Object.entries(unusable)) {
      stubFetch(t, Response.json(data));
      await assert.rejects(
        makePrimer(selected, segments),
        { message: `${label}の応答から予習を読み取れませんでした。`, status: 502 },
        reason,
      );
      t.mock.restoreAll();
    }
  });
  test(`${id}: the shared time limit covers the whole response`, async (t) => {
    const signal = new AbortController().signal;
    const limit = t.mock.method(AbortSignal, 'timeout', () => signal).mock;
    const timeout = new DOMException('timed out', 'TimeoutError');
    const mock = stubFetch(t, {
      ok: true,
      json: async () => {
        throw timeout;
      },
    });
    await assert.rejects(makePrimer(selected, segments), timeout);
    assert.deepEqual(limit.calls[0].arguments, [140000]);
    assert.equal(mock.calls[0].arguments[1].signal, signal);
  });
  test(`${id}: missing settings fail before any request`, async (t) => {
    const mock = stubFetch(t, Response.json(success));
    const prefix = id.toUpperCase();
    await assert.rejects(
      makePrimer({ ...selected, [prefix + '_API_KEY']: undefined }, segments),
      { message: `${label} API キーの設定が必要です。`, status: 503 },
    );
    await assert.rejects(
      makePrimer({ ...selected, [prefix + '_MODEL']: undefined }, segments),
      { message: `${prefix}_MODEL の設定が必要です。`, status: 503 },
    );
    assert.equal(mock.callCount(), 0);
  });
}

test('PRIMER_PROVIDER alone switches the service; the prompt and schema stay the same', async (t) => {
  let mock = stubFetch(t, Response.json(providers[0].success));
  await makePrimer({ ...env, PRIMER_PROVIDER: 'openai' }, segments);
  const openai = sentRequest(mock);
  t.mock.restoreAll();
  mock = stubFetch(t, Response.json(providers[1].success));
  await makePrimer({ ...env, PRIMER_PROVIDER: 'anthropic' }, segments);
  const claude = sentRequest(mock);

  // 指示文とスキーマの中身は両者で同じことだけを確かめ、残りの送信内容は固定する。
  const { instructions, input } = openai.body;
  const { schema } = openai.body.text.format;
  assert.ok(instructions.includes('予習を作る'));
  assert.equal(input, JSON.stringify(segments.map((s, i) => [i, s.text])));
  assert.ok(schema.required.includes('summary_ja'));
  assert.deepEqual(openai, {
    url: 'https://api.openai.com/v1/responses',
    method: 'POST',
    headers: {
      Authorization: 'Bearer openai-key',
      'Content-Type': 'application/json',
    },
    body: {
      model: 'openai-model',
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 4500,
      instructions,
      input,
      text: {
        format: { type: 'json_schema', name: 'episode_primer', strict: true, schema },
      },
    },
  });
  assert.deepEqual(claude, {
    url: 'https://api.anthropic.com/v1/messages',
    method: 'POST',
    headers: {
      'x-api-key': 'anthropic-key',
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'Content-Type': 'application/json',
    },
    body: {
      model: 'anthropic-model',
      max_tokens: 16000,
      fallbacks: 'default',
      system: instructions,
      messages: [{ role: 'user', content: input }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
    },
  });
});

test('an unknown or missing provider is rejected without a request', async (t) => {
  const mock = stubFetch(t, Response.json({}));
  for (const PRIMER_PROVIDER of ['toString', '', undefined])
    await assert.rejects(makePrimer({ ...env, PRIMER_PROVIDER }, segments), {
      message: 'PRIMER_PROVIDER には openai か anthropic を指定してください。',
      status: 503,
    });
  assert.equal(mock.callCount(), 0);
});
