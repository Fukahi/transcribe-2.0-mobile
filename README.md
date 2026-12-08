<p align="center">
  <img src="assets/app-icon.webp" width="112" height="112" alt="アプリアイコン">
</p>

<h1 align="center">オフライン文字起こし</h1>

<p align="center">
  <b>Transcribe 2.0 Mobile JP</b><br>
  端末内で完結する、日本語向けの音声レコーダー兼文字起こしアプリ（Android / ブラウザ PWA）
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <a href="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/build-apk.yml"><img alt="Build Android APK" src="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/build-apk.yml/badge.svg"></a>
</p>

<p align="center">
  日本語 | <a href="README.en.md">English</a>
</p>

---

Cohere のオープンウェイト音声認識モデル **[Cohere Transcribe 2.0 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)**（450M パラメータ）を、スマートフォンやブラウザの中だけで動かす文字起こしアプリです。
録音も文字起こしも端末内で行い、音声をクラウドに送りません。ログインも不要です。

- **ブラウザ版（PWA、インストール不要）**: https://fukahi.github.io/transcribe-2.0-mobile-jp/
- **Android 版（APK）**: [Releases](https://github.com/Fukahi/transcribe-2.0-mobile-jp/releases) から取得、または[自分でビルド](#ビルド方法)

> [!NOTE]
> これは個人による**非公式**プロジェクトです。Cohere、transcribe.cpp、CrispASR の各プロジェクトとは関係ありません。

## 主な機能

- **端末内だけで推論**: 音声データを外部サーバーに送りません。初回にモデルをダウンロードしたあとは機内モードでも動きます。
- **話しながら文字起こし**: Silero VAD v6.2 で発話の区切りを検出し、録音中に文字起こしを表示します。停止後に全体を確定し、単語ごとのタイムスタンプを付けます。
- **録音画面**: 波形とリアルタイムの文字起こしを上下に並べて表示します。一時停止・破棄にも対応。
- **録音一覧**: 録音ごとのカードに発話区間のタイムラインバーを表示。タイトルと本文を全文検索できます。
- **詳細画面**: 単語をタップするとその位置から再生。再生中の単語はハイライトされます。
- **音声ファイルの取り込み**: wav / mp3 / m4a などの既存ファイルを文字起こしできます。Android では他アプリからの「共有」「アプリで開く」にも対応しています。
- **出力**: 本文のコピー・共有、SRT 字幕形式でのコピー。
- **整文（Clean）モード**: フィラーを除いた読みやすい文章と、言い淀みを残した逐語的な文章を切り替えられます。
- **モデルの切り替え**: 軽量な Q4 系と高精度な Q8_0 をアプリ内でダウンロード・切り替えできます。

## プライバシー

- 録音・文字起こし結果は端末内（Android はアプリ専用領域、PWA はブラウザの IndexedDB / OPFS）にだけ保存されます。
- ネットワーク通信は、モデルファイルを Hugging Face からダウンロードするときだけです。ダウンロードしたファイルは SHA-256 で検証します。
- Android 版はクラウドバックアップとデバイス間転送の対象からアプリのデータを外しています（`allowBackup="false"`）。
- 解析・広告・トラッキングの SDK は入っていません。

## 動作要件

| | 要件 |
|---|---|
| Android | Android 9（API 28）以上、**arm64-v8a** の端末。モデル用に 0.5〜1 GB 程度の空き容量 |
| ブラウザ（PWA） | Service Worker、WebAssembly スレッド（SharedArrayBuffer / クロスオリジン分離）、OPFS に対応したブラウザ。モデル用に 300〜500 MB 程度の空き容量 |

## エンジンとモデル

| プラットフォーム | 推論エンジン | Q4 系 | Q8_0 |
|---|---|---:|---:|
| Android | [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)（ggml / C++、JNI 経由） | `Q4_K_M` 319 MB | 503 MB |
| PWA | [CrispASR](https://github.com/CrispStrobe/CrispASR) の WebAssembly ビルド | `Q4_K` 270.5 MB | 481.1 MB |

ブラウザ版について:

- **4 スレッド・低ヒープ構成**: CrispASR を `proxy-to-pthread` でビルドし、UI を止めずに推論します。
- **無音トリム**: 先頭と末尾の無音を除いてから推論するので、待ち時間が短くなります。
- **発話ごとの先読み**: 録音中、発話の区切りごとに先に文字起こしを進めておくため、停止後の待ち時間がほとんどありません。
- ホーム画面に追加すると、アプリのように起動できます。

### 実測パフォーマンス（Android / Google Pixel 8a、Tensor G3、CPU のみ）

| モデル | 容量 | スレッド | 10 秒の音声の推論時間 | RTF（速度） | ピーク RAM |
|---|---:|---:|---:|---:|---:|
| `Q4_K_M`（推奨） | 319 MB | 4 | 2.35 s | 0.235（4.26 倍速） | ~545 MB |
| `Q8_0` | 503 MB | 4 | 3.16 s | 0.315（3.17 倍速） | ~764 MB |

## ビルド方法

### Android

必要なもの: JDK 17 以上、Android SDK（Platform 35）、Android NDK `27.2.12479018`、CMake `3.22.1`

```bash
git clone https://github.com/Fukahi/transcribe-2.0-mobile-jp.git
cd transcribe-2.0-mobile-jp
mkdir -p third_party
git clone --depth 1 --branch v0.6.0 --recurse-submodules --shallow-submodules \
  https://github.com/handy-computer/transcribe.cpp.git third_party/transcribe.cpp
./gradlew assembleDebug    # app/build/outputs/apk/debug/app-debug.apk
```

GitHub Actions の **Build Android APK** ワークフローでも `arm64-v8a` 用の APK をビルドできます（main への push ごとにデバッグ版を Artifacts に保存し、`v*` タグでは署名済みの APK を Releases に公開します）。

### ブラウザ版（PWA）

`pwa/` はビルド不要の静的ファイルです。推論エンジン（CrispASR の WASM）の取得方法とローカルでの動かし方は [CONTRIBUTING.md](CONTRIBUTING.md#pwa) を見てください。
main ブランチの `pwa/` を更新すると、GitHub Pages に自動でデプロイされます。

### テスト

```bash
npm test   # PWA の VAD・無音トリムなどのユニットテスト（Node.js 20 以上、依存パッケージなし）
```

## コントリビュート

Issue・Pull Request を歓迎します。[CONTRIBUTING.md](CONTRIBUTING.md) と [行動規範](CODE_OF_CONDUCT.md) を読んでください。
セキュリティ上の問題は公開 Issue にせず、[SECURITY.md](SECURITY.md) の手順で報告してください。

## ライセンス・謝辞

このアプリのソースコードは [Apache License 2.0](LICENSE) で公開しています。

使用しているソフトウェアとモデル（詳細とライセンス全文は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）:

- 音声認識モデル: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)（Apache-2.0）
  - GGUF 変換: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf)（Android 版）、[cstr/cohere-transcribe-2.0-nano-GGUF](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF)（PWA 版）（いずれも Apache-2.0）
- 推論エンジン: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)（MIT、ggml を含む）、[CrispStrobe/CrispASR](https://github.com/CrispStrobe/CrispASR)（MIT）
- VAD: [Silero VAD v6.2](https://github.com/snakers4/silero-vad)（MIT、GGUF: [handy-computer/silero-vad-v6.2-gguf](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf)）

モデルの重みはこのリポジトリにも APK にも含まれていません。アプリ内で選んだときに Hugging Face から直接ダウンロードされます。
