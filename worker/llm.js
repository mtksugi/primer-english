import { RequestError } from './net.js';

const timeout = 140000;

// 各プロバイダーの違いだけを持つ。readText は、最後まで生成できた応答の本文を返し、
// 途切れや拒否など使えない応答では null を返す。
const providers = {
  openai: {
    label: 'OpenAI',
    keyName: 'OPENAI_API_KEY',
    modelName: 'OPENAI_MODEL',
    url: 'https://api.openai.com/v1/responses',
    headers: (key) => ({ Authorization: 'Bearer ' + key }),
    body: ({ model, instructions, input, name, schema }) => ({
      model,
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 4500,
      instructions,
      input,
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    }),
    readText: (data) =>
      data.status === 'completed'
        ? data.output
            ?.flatMap((item) => item.content || [])
            .filter((c) => c.type === 'output_text')
            .map((c) => c.text)
            .join('')
        : null,
  },
  anthropic: {
    label: 'Claude',
    keyName: 'ANTHROPIC_API_KEY',
    modelName: 'ANTHROPIC_MODEL',
    url: 'https://api.anthropic.com/v1/messages',
    headers: (key) => ({
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    }),
    body: ({ model, instructions, input, schema }) => ({
      model,
      // 思考の分も含む上限。
      max_tokens: 16000,
      // 安全判定で断られたときは、Anthropicが推奨する別モデルで続ける。
      fallbacks: 'default',
      system: instructions,
      messages: [{ role: 'user', content: input }],
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema },
      },
    }),
    // stop_reason は max_tokens・refusal・schema_enforcement_failed などになりうる。
    readText: (data) =>
      data.stop_reason === 'end_turn'
        ? data.content?.findLast((c) => c.type === 'text')?.text
        : null,
  },
};

export const providerNames = Object.keys(providers);

export async function generateJson(env, { name, schema, instructions, input }) {
  const id = env.PRIMER_PROVIDER || 'openai';
  if (!Object.hasOwn(providers, id))
    throw new RequestError(
      'PRIMER_PROVIDER には ' + providerNames.join(' か ') + ' を指定してください。',
      503,
    );
  const provider = providers[id];
  const key = env[provider.keyName];
  if (!key)
    throw new RequestError(provider.label + ' API キーの設定が必要です。', 503);
  const model = env[provider.modelName];
  if (!model)
    throw new RequestError(provider.modelName + ' の設定が必要です。', 503);
  const response = await fetch(provider.url, {
    method: 'POST',
    headers: { ...provider.headers(key), 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify(
      provider.body({ model, instructions, input, name, schema }),
    ),
  });
  if (!response.ok)
    throw new RequestError(
      provider.label +
        'で予習を生成できませんでした（HTTP ' +
        response.status +
        '）。',
      502,
    );
  try {
    return JSON.parse(provider.readText(await response.json()) || '');
  } catch (error) {
    // 本文の受信中のタイムアウトや切断は、そのまま伝える。
    if (!(error instanceof SyntaxError)) throw error;
    throw new RequestError(
      provider.label + 'の応答から予習を読み取れませんでした。',
      502,
    );
  }
}
