# Yohaku

Webページのマージン・パディング・gapをドラッグで調整するChrome拡張（Manifest V3、ビルドなし）。

## UIを触るときの決まり

`extension/ui/`、`extension/content/`、`extension/_locales/` を作る・直すときは必ず次の順で進める。

1. 先に `DESIGN.md` を読む。Skill `frontend-design-check` に従う。
2. デザインの値は `extension/ui/tokens.css` のトークンだけを使う。間隔・角丸・文字サイズ・コンポーネントの大きさを直接書かない。
3. 終わったら `npm run lint:tokens`、`npm test`、`npm run screenshots` を実行する。
4. `screenshots/` の画像をすべて開いて、揃え・余白・階層・モバイル表示を確かめる。問題があれば直して3に戻る。
5. 見た画像と見つけた問題を報告に書く。見ていないものを「確認した」と書かない。

編集のたびにlintが自動で走る（`.claude/settings.json` のフック）。違反が出たらその場で直す。

## コマンド

- `npm test`：lint、単体テスト、実ブラウザでのテスト
- `npm run screenshots`：15状態を `screenshots/` に出力
- `npm run package`：`dist/` に配布用zipを作る
