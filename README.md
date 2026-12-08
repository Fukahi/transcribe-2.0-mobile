# オフライン文字起こし (Transcribe 2.0 Mobile JP)

オリジナルのダークモード UI を備えた、**完全オフライン・日本語最適化の音声レコーダー兼文字起こしアプリ**（Android APK ＋ サーバー不要のブラウザ PWA / OSS Apache 2.0）。録音だけでなく、**音声ファイルのオフライン取り込み**（ファイル選択・共有インテント）にも Android / PWA の両方で対応しています。

* **Web アプリ / PWA（サーバー不要・ブラウザ完結）**: https://fukahi.github.io/transcribe-2.0-mobile-jp/
* **Android ネイティブ APK**: GitHub Actions / Releases から `arm64-v8a` APK をビルド可能

Cohere のオープンウェイト音声認識モデル **[Cohere Transcribe 2.0 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)**（450M パラメータ）を **[transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)**（ggml C++ ネイティブ推論）と **Silero VAD v6.2** で端末内実行します。クラウド API・通信・ログインは一切不要です。

## 主な機能

- **完全ローカル推論**: 音声データを外部サーバに一切送信しません（初回モデルダウンロード後は機内モードで動作）。
- **Material 3 ベースのダークモード UI**:
  - 録音一覧の月別カード＋**Silero VAD 発話区間タイムラインバー**＋全文検索
  - 録音画面の**スクロール波形 / リアルタイム文字起こし** 2 択トグル
  - 詳細画面の **10ms 単語タイムスタンプ連動シーク**（タップした単語の瞬間から即再生）
- **リアルタイム疑似ストリーミング**: Silero VAD v6.2 で発話を検出し、話しながらライブ表示＋停止後に 10ms タイムスタンプ付きで高精度確定。
- **量子化モデル切替**: Android は `Q4_K_M`（319 MB・高速推奨）/ `Q8_0`（503 MB・高精度）、PWA は `Q4_K`（270.5 MB）/ `Q8_0`（481.1 MB）をアプリ内から取得・切替可能。
- **音声ファイルのオフライン取り込み**: 既存の音声（wav / mp3 / m4a など）をそのまま文字起こし。
- **Clean / Verbatim 切替 & SRT 字幕コピー**: フィラー除去・言い淀み保持の切替、ワンタップコピー・共有・SRT 書き出しに対応。

## ブラウザ PWA について

- **推論エンジン**: [CrispASR](https://github.com/CrispStrobe/CrispASR) の WebAssembly ビルド。ブラウザ向けに最適化した **4 スレッド・低ヒープ（`proxy-to-pthread`）構成**で、UI を止めずに推論します。
- **無音トリム（VAD）**: 先頭・末尾の無音を自動で除去して推論時間を短縮します。
- **発話ごとの先読み文字起こし**: 録音中に発話の区切りで先読み変換し、停止後の待ち時間をほぼゼロにします。
- **モデルサイズ（プラットフォームごとに異なります）**:

| プラットフォーム | エンジン | Q4 系 | Q8_0 |
|---|---|---:|---:|
| Android | transcribe.cpp | `Q4_K_M` 319 MB | 503 MB |
| PWA | CrispASR | `Q4_K` 270.5 MB | 481.1 MB |

- 初回のモデル保存後は機内モードでも動作します（インストールすればホーム画面アイコンから起動可能）。

## 実測パフォーマンス（Google Pixel 8a / Tensor G3 / ARM64 CPU）

| モデル量子化 | 容量 | スレッド | 10秒音声の推論時間 | RTF（速度） | ピーク RAM |
|---|---:|---:|---:|---:|---:|
| `Q4_K_M`（推奨） | 319 MB | 4 | 2.35 s | 0.235（4.26x） | ~545 MB |
| `Q8_0` | 503 MB | 4 | 3.16 s | 0.315（3.17x） | ~764 MB |

## ビルド方法

```bash
git clone https://github.com/Fukahi/transcribe-2.0-mobile-jp.git
cd transcribe-2.0-mobile-jp
mkdir -p third_party
git clone --depth 1 --branch v0.6.0 --recurse-submodules --shallow-submodules \
  https://github.com/handy-computer/transcribe.cpp.git third_party/transcribe.cpp
./gradlew assembleRelease
```

または GitHub Actions の **Build Android APK** ワークフローから `arm64-v8a` 用 APK を自動生成できます。

## ライセンス・謝辞

- アプリ本体: **Apache License 2.0**
- 音声認識モデル: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)（Apache 2.0） / GGUF: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf)
- 推論エンジン: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)（MIT）
- VAD: [Silero VAD v6.2](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf)（MIT）
