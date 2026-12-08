# コントリビューションガイド / Contributing

Issue や Pull Request を歓迎します。日本語・英語どちらでも構いません。
Issues and pull requests are welcome, in Japanese or English.

## はじめに / Before you start

- バグ報告・機能要望は [Issues](../../issues) からテンプレートを選んで作成してください。
- 大きな変更（UI の大幅な変更、依存ライブラリやモデルの追加・入れ替えなど）は、実装前に Issue で相談してもらえると助かります。
- セキュリティ上の問題は公開 Issue にせず、[SECURITY.md](SECURITY.md) の手順で報告してください。

## リポジトリ構成 / Repository layout

| パス | 内容 |
|---|---|
| `app/` | Android アプリ（Kotlin / Jetpack Compose、JNI 経由で transcribe.cpp を呼び出し） |
| `app/src/main/cpp/` | JNI ブリッジ（`transcribe_jni.cpp`）と CMake 設定 |
| `pwa/` | サーバー不要のブラウザ版（素の HTML / CSS / JS、ビルド不要） |
| `scripts/` | PWA の準備スクリプト（WASM 取得・パッチ・アイコン生成） |
| `tests/` | PWA の純粋関数（VAD・無音トリム等）のユニットテスト |
| `.github/workflows/` | CI（テスト、APK ビルド、WASM ビルド、GitHub Pages デプロイ） |

## 開発環境 / Development setup

### Android アプリ

必要なもの:

- JDK 17 以上
- Android SDK（Platform 35 / Build-Tools 35.0.0）
- Android NDK `27.2.12479018` と CMake `3.22.1`
- 動作確認用の arm64-v8a 端末（実機、または Apple Silicon Mac 上の arm64 エミュレータ。x86_64 向けにはビルドしていません）

```bash
mkdir -p third_party
git clone --depth 1 --branch v0.6.0 --recurse-submodules --shallow-submodules \
  https://github.com/handy-computer/transcribe.cpp.git third_party/transcribe.cpp
./gradlew assembleDebug
# 実機へインストール
./gradlew installDebug
```

`third_party/` は `.gitignore` 済みです。transcribe.cpp のバージョンを上げる場合は、
`.github/workflows/build-apk.yml` の `TRANSCRIBE_CPP_SHA` とドキュメント中のタグも合わせて更新してください。

### PWA

`pwa/` はビルド不要の静的ファイルです。ただし推論エンジン（CrispASR の WASM）と PNG アイコンはリポジトリに含めていないため、
最初に `scripts/prepare-pwa.sh` で用意します（GitHub Pages へのデプロイと同じスクリプトです。curl・Python 3・[Pillow](https://pypi.org/project/pillow/) が必要）。

```bash
pip install pillow          # 未インストールの場合
scripts/prepare-pwa.sh      # WASM の取得・SHA-256 検証・パッチ適用、アイコン生成
python3 -m http.server -d pwa 8080
```

`http://localhost:8080/` を開いてください。Service Worker が COOP/COEP ヘッダーを付けるため、初回は自動で 1 回再読み込みされます
（Service Worker とマイクは `localhost` か HTTPS でのみ動作します）。生成されるファイルは `.gitignore` 済みです。

### テスト

```bash
npm test
# もしくは
node --test tests/pwa-utils.test.js
```

`pwa/app.js` の `// <pure-utils>` 〜 `// </pure-utils>` の範囲は DOM に依存しない関数をまとめたブロックで、
テストはこの範囲を直接読み込んで実行します。マーカーを消したり、この範囲に DOM 依存のコードを入れたりしないでください。

## Pull Request のお願い / Pull request checklist

- 1 つの PR では 1 つの目的に絞ってください。
- `npm test` が通ることを確認してください。Android 側を変更した場合は `./gradlew assembleDebug` が通ることと、実機での動作確認の内容を PR に書いてください。
- PWA のファイル（`pwa/*.js`, `pwa/*.css`, `pwa/index.html`）を変更した場合は、`pwa/sw.js` の `CACHE_NAME` のバージョンを上げてください（古いキャッシュが残らないようにするため）。
- コミットメッセージは既存の履歴に合わせて [Conventional Commits](https://www.conventionalcommits.org/ja/) 風（`feat:`, `fix:`, `docs:` など）でお願いします。
- 新しい依存ライブラリやモデルを追加する場合は、ライセンスを確認し [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) に追記してください。
- 音声データや文字起こし結果を外部に送信する変更は受け付けません（このアプリの前提である「完全オフライン」を崩すため）。

## リリース手順（メンテナ向け） / Releasing (maintainers)

1. `app/build.gradle.kts` の `versionCode` を 1 増やし、`versionName` を更新する。
2. リポジトリの **Settings → Secrets and variables → Actions** に以下が登録されていることを確認する。
   - `RELEASE_KEYSTORE_BASE64`（署名鍵 `.jks` を base64 にしたもの）
   - `RELEASE_KEYSTORE_PASSWORD` / `RELEASE_KEY_ALIAS` / `RELEASE_KEY_PASSWORD`
3. `main` にマージ後、`v0.1.0` のようなタグを push すると **Build Android APK** ワークフローが署名済み APK・
   `SHA256SUMS.txt`・ライセンス文書を GitHub Releases に公開する。

署名鍵はリポジトリにコミットしないでください（`*.jks` / `*.keystore` は `.gitignore` 済み）。一度公開した APK と
異なる鍵で署名すると、ユーザーはアップデートできなくなります。鍵とパスワードは必ずバックアップしてください。

## ライセンス / License

コントリビュートいただいた内容は、このリポジトリと同じ [Apache License 2.0](LICENSE) の下で提供されるものとします
（Apache License 2.0 第 5 条）。

By contributing, you agree that your contributions will be licensed under the
[Apache License 2.0](LICENSE) (Section 5 of the license).
