[English](README.md) | [简体中文](README.zh-CN.md) | 日本語

# OpenChamber Command Code Usage

OpenChamber の中で Command Code の使用量を直接確認できる、軽量な拡張機能です。

## プレビュー

![Command Code Usage preview](assets/preview.png)

## 機能

- プランとアカウントの状態を表示
- 月間の使用額、総額、割合、残りの額、請求期間の終了日を表示
- 直近の使用量メーターは、1〜24 時間の範囲で表示枠を選択可能 (次回以降も保持)
- 5 時間枠と週間枠の使用量、割合、リセット時刻を表示
- 現在の請求期間のリクエスト数、料金、入出力 token 数、成功率を表示
- 手動更新に対応。パネルを開いたときに 1 回更新し、開いている間は 5 分ごとに更新
- チャットパネルの **Work Status** セクションに、Current・Monthly・5 時間枠・週間枠の
  同じメーターを 4 行で表示し、開いている間は 1 分ごとに更新

## 必要条件

- Extension に対応した OpenChamber
- Command Code の API キー、または同じマシンでの Command Code ログイン

### API キーの取得元

拡張機能は次の順にキーを探します。

1. **Settings → Integrations → Command Code**（推奨）。`Authorization` ヘッダーは
   OpenChamber が付与するため、キーをディスクから読みません。
2. `~/.commandcode/auth.json`（`{"apiKey": "…"}`）。このマシンで Command Code に
   ログインすると作成されます。
3. OpenCode の Command Code プラグインでログインした場合のプロバイダーストア。

Integrations カードは、拡張機能が `network` 権限で承認された後に表示されます。
キーが無い場合や API が拒否した場合は、上記のファイルにフォールバックします。

## インストール

OpenChamber の実行に必要なビルド済みファイルはリポジトリに含まれています。
Git URL からインストールする場合、OpenChamber は拡張機能のために
`npm install` や TypeScript のビルドを実行しません。そのため、
`panel/main.js` と `service/main.js` をコミットしています。

## OpenChamber へのインストール

1. OpenChamber を開きます。
2. **Settings → Extensions** に移動します。
3. `https://github.com/dai1012/openchamber-commandcode-usage` を貼り付けます。
4. **Add** をクリックします。
5. network と local service の権限を承認します。

## 仕組み

```text
OpenChamber panel
    ↓
拡張機能の local service
    ↓
Command Code API (api.commandcode.ai)
```

パネルは OpenChamber host を通じて拡張機能の local service を呼び出します。
サービスはローカルの Command Code ログインを読み取り、billing/usage API を
直接呼び出して、解析した usage をパネルに返します。

## プライバシー / セキュリティ

- 拡張機能は Command Code の資格情報を次の順で読み取り、認証します：`COMMAND_CODE_API_KEY` / `COMMANDCODE_API_KEY` / `CMD_API_KEY` 環境変数 → `~/.commandcode/auth.json` → OpenCode の provider ストア（`~/.local/share/opencode/auth.json`）。
- API key はリクエスト時に読み取るだけで、保存・ログ出力・Command Code API 以外への送信は行いません。
- local service は localhost（`127.0.0.1`）だけで待ち受けます。
- usage データを第三者のサーバーへアップロードしません。
- API のエラー本文はパネルへ返さず、短い固定メッセージのみを返します。

## 対応プラットフォーム

検証済み：

- Windows
- OpenChamber 2.8.0、Command Code `goat` プラン

その他のプラットフォームは、Command Code のログインがあれば動作する可能性がありますが、
検証済みとはしていません。

## 開発

リポジトリには TypeScript のソース、テスト、OpenChamber に必要なビルド済みファイルが
含まれています。

```sh
npm install
npm test
npm run build
```

`panel/main.js` はブラウザ用の IIFE です。`service/main.js` は OpenChamber の
local-service contract が要求する Node service のエントリーポイントです。
