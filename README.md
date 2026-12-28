# Primer English

英語のPodcastを選び、日本語で話題・流れ・表現を予習してから、元の音声をiPhoneで聴く本人用のWebアプリです。[アプリを開く](https://primer-english.mtk-sugi.workers.dev)

## iPhoneで使う

1. Safariでアプリを開き、Cloudflare Accessの本人用メール認証を済ませます。共有メニューからホーム画面にも追加できます。
2. 番組を開き、英語タイトルで過去回を選びます。「番組を追加」からおすすめ番組または公開RSSを登録できます。各番組の「一覧を更新」で新着を取り込みます。
3. 「予習を作る」を押します。処理はCloudflare上で続き、画面を離れても同じ回を開くと続きを確認できます。配信元の紹介文を読んだり、すぐに再生したりすることもできます。
4. 予習を読んだら「再生する」を押します。英語表現をタップすると該当箇所から再生します。文字起こしを開くと、今の発話が自動で表示されます。下部のボタンで前後10秒の移動と一時停止ができ、縦線と左向き三角のボタン（最初に戻る）で冒頭から聞き直せます。
5. どの画面でも、上部の「表現の復習」から全番組の英語表現をABC順に見返せます。英語や日本語の意味で検索し、「出典」から元の回を開けます。
6. 予習・復習で表現の横にあるスピーカーを押すと、その英語だけを聞けます。本編の再生中に押した場合は本編が一時停止します。

## 構成

静的なHTML・CSS・JavaScriptをCloudflare Workerから配信します。Cloudflare Accessが全URLを保護し、Workerでも署名・発行元・アプリのAUDを検証します。公開リポジトリに音声、英語の文字起こし、生成済みの予習、APIキーは含めません。

D1に番組、各回の情報、文字起こし、予習を保存します。Workflowsが生成処理を担当し、配信元の時刻付き文字起こし（WebVTT・SRT・Podcast用JSON、Lex Fridmanの公式文字起こし）を優先します。音声認識が必要な回はRSS音声を一度だけ非公開R2（30日で自動削除）へ一時キャッシュし、その同じ音声をフレーム単位で分割してWorkers AIのWhisperに渡します。CBR MP3の冒頭・末尾に広告がある場合はフレーム境界で切り落として時刻を0:00基準にそろえ、再生時も同一オリジンのRange配信で返します。予習はAnthropic Messages API（Claude Opus 5.6）で生成し、OpenAI Responses API（GPT-6.2 Sol）にも切り替えられます（[切り替え方](#予習を生成するaiの切り替え)）。キャッシュがない回や失効後は番組の配信元へ接続します。

## 開発とテスト

Node.js 24とnpmを使用します。

```sh
npm ci
npx wrangler d1 migrations apply primer-english --local
npm run dev
```

開発時の認証省略はlocalhostに限定されます。生成を試す場合はローカルの `.dev.vars` に、使うAIのAPIキー（`OPENAI_API_KEY` / `ANTHROPIC_API_KEY`）を設定し（OpenAIで試すときは `PRIMER_PROVIDER=openai` も加える）、Workers AIに接続できるCloudflareアカウントでWranglerにログインします。

```sh
npm test
npx playwright install chromium webkit
npm run test:ui
```

Nodeのテストは一時SQLiteを使います。ブラウザテストは架空の番組と45秒の音声でライブラリ、生成の失敗と再試行、再生を検証します。`tests/app.spec.js` だけは6秒の音声を使い、APIを模擬せず、ローカルのWorkerとD1（`.wrangler/e2e`、実行のたびに作り直し）を動かし、再生の記録が画面からDBまで届いて残ることを確かめます。Cloudflareへのログインは不要で、予習の生成は対象外です。GitHub Actionsでも両方を実行します。

## 予習を生成するAIの切り替え

`wrangler.jsonc` の `vars` で選びます。

| 変数 | 内容 |
|---|---|
| `PRIMER_PROVIDER` | `anthropic`（現在の設定）か `openai` |
| `OPENAI_MODEL` / `ANTHROPIC_MODEL` | それぞれで使うモデル |

APIキーはWorker Secretの `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` に、Cloudflareダッシュボードの該当Workerの **設定（Settings）> 変数とシークレット（Variables and Secrets）** か `npx wrangler secret put ANTHROPIC_API_KEY` で登録します。必要なのは選んだ側のキーだけです。キーを登録してから `PRIMER_PROVIDER` を変え、`main` へのマージで反映します。生成済みの予習は変わりません。

切り替える前に、同じ文字起こしから両方の予習を作って比べられます。キーは環境変数か `.dev.vars` から、モデルは `wrangler.jsonc` から読み（同名の環境変数があれば優先）、設定したモデル名と一緒に結果をMarkdownで出力します。実行のたびに両方のAPIの利用料がかかります。

```sh
npm run --silent compare:primer -- <文字起こしのURLかファイル>
```

文字起こしはアプリが対応する形式（WebVTT・SRT・Podcast用JSONなど）で指定します。

## デプロイ

本番環境は Cloudflare Workers Builds と GitHub リポジトリを連携し、`main` ブランチへのマージ時に自動で D1 マイグレーションと Cloudflare Workers へのデプロイを実行します（GitHub Actions のテスト通過後にマージします）。既存の Worker Secret（`OPENAI_API_KEY` / `ANTHROPIC_API_KEY`）と Cloudflare Access ポリシーは維持されます。

### 初回の Cloudflare Workers Builds 設定

Cloudflare ダッシュボードの該当 Worker（`primer-english`）で **設定（Settings）> ビルド（Build）** から GitHub リポジトリを接続し、次の設定を行います（`wrangler.jsonc` で `preview_urls: false` を指定しているため、本番環境のみが対象です）。

- **本番ブランチ（Production branch）**: `main`
- **ビルドコマンド（Build command）**: `npm test`（Node.js 24 はルート直下の `.nvmrc` から自動選択されます）
- **デプロイコマンド（Deploy command）**: `npm run deploy:production`（未適用の D1 マイグレーション適用 → `wrangler deploy`）
- **非本番ブランチ（Builds for non-production branches）**: プレビュー向けビルド設定がある場合は **無効（OFF）** にします（単一の本番 D1 構成に合わせ、PR ブランチからの誤デプロイや誤マイグレーションを防ぎます）
- **API トークン権限**: 接続時は既定の「新しいトークンが自動的に作成されます」のまま接続し、接続後に画面右上プロフィールアイコン → **設定** → **API 認証情報** → **API トークン** から作成された `Workers Builds - ...` トークンを編集して、アカウントポリシーに **`D1 Read` / `D1 Write`**（対象アカウントに限定）を追加します。D1 権限を付けない場合は **デプロイコマンド** を `npm run deploy` とし、マイグレーション追加時のみ事前に手動で `npm run migrate:remote` を実行します。

`wrangler d1 migrations apply primer-english --remote` は CI/CD などの非対話環境では確認プロンプトを省略し、自動でバックアップ取得・未適用マイグレーションの適用・失敗時のロールバックを行います。デプロイの成否とログは `main` マージ後のコミット（およびマージ済み PR）の GitHub Checks（Cloudflare Workers Builds）と Cloudflare ダッシュボードから確認できます。

手動で更新する場合は、テストが通ってから次のコマンドを実行します。

```sh
npm run deploy:production
```

別アカウントで運用する場合は専用D1を作成し、Wrangler設定のD1 ID、チームドメイン、Access AUDをその環境に合わせます。Workerの全トラフィックに本人のみを許可するAccessポリシーを適用し、Worker Secretに使うAIのAPIキーを登録します。

[製品仕様](SPEC.md)・[UI設計指針](docs/ui-design.md)・[変更管理と各フェーズのレビュー](CONTRIBUTING.md)・[検証結果](docs/reviews.md)
