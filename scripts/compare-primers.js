// 同じ文字起こしから、対応する全プロバイダーの予習を本番と同じ処理で作り、Markdownで並べる。
// 使い方: npm run --silent compare:primer -- <文字起こしのURLかファイル>
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';
import { providerNames } from '../worker/llm.js';
import { download, RequestError } from '../worker/net.js';
import { makePrimer } from '../worker/primer.js';
import { joinSentences, parseTranscript } from '../worker/transcript.js';

const source = process.argv[2];
if (!source) {
  console.error('文字起こしのURLかファイルを指定してください。');
  process.exit(1);
}
const segments = joinSentences(
  parseTranscript(
    /^https?:/.test(source)
      ? await download(source, { limit: 5 * 1024 * 1024 })
      : await readFile(source, 'utf8'),
  ),
);
if (!segments.length) {
  console.error('時刻付きの発話を読み取れませんでした。');
  process.exit(1);
}
const env = {
  ...unstable_readConfig({
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
  }).vars,
  ...process.env,
};

function markdown({ primer, contentRange }) {
  return [
    '### 話題\n\n' + primer.summary_ja,
    '### 話の流れ\n\n' +
      primer.outline
        .map((o) => `- ${Math.round(o.start_sec)}秒　${o.title_ja}（${o.title_en}）`)
        .join('\n'),
    '### 英語表現\n\n' +
      primer.vocabulary
        .map((v) => `- **${v.term}**　${v.meaning_ja}\n  - ${v.example_en}（${Math.round(v.start_sec)}秒）`)
        .join('\n'),
    '### 背景\n\n' + primer.background_ja,
    `### 本編の範囲\n\n発話${contentRange.start}〜${contentRange.end}（全${segments.length}件）`,
  ].join('\n\n');
}

const results = await Promise.all(
  providerNames.map(async (name) => {
    const started = performance.now();
    let body;
    try {
      body = markdown(
        await makePrimer({ ...env, PRIMER_PROVIDER: name }, segments),
      );
    } catch (error) {
      process.exitCode = 1;
      // 想定外の例外文にはキーが含まれうるので、種類だけを出す。
      body =
        '生成に失敗しました: ' +
        (error instanceof RequestError ? error.message : error.name);
    }
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    return `## ${name}（${env[name.toUpperCase() + '_MODEL']}、${seconds}秒）\n\n${body}`;
  }),
);
console.log([`# 予習の比較\n\n${source}`, ...results].join('\n\n'));
