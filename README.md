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

## Whisper 系モデル比較ベンチマーク

同一端末・同一ランタイム・同一音声・同一スコアリングで、Cohere Transcribe 2.0 Nano と Whisper 系の ggml 量子化モデルを比較した結果です（日本語、貪欲デコード）。再現手順は [`benchmarks/run_ja_benchmark.py`](benchmarks/run_ja_benchmark.py)、生データは [`benchmarks/results_pixel8a.json`](benchmarks/results_pixel8a.json) にあります。

### 計測条件

| 項目 | 内容 |
|---|---|
| 端末 | Google Pixel 8a（Tensor G3 / ARM64 / RAM 8 GB）、CPU のみ、**4 スレッド** |
| ランタイム | **全モデル共通**: `transcribe.cpp` v0.6.0（`libtranscribe.so` + ggml `libggml-cpu-armv8.6_2.so`、`backend=cpu`）。`transcribe.cpp` は Whisper の `.bin` を直接ロードできるため、全モデルで同一の推論基盤を使用 |
| デコード | 貪欲（Whisper は `temperature=0`・温度フォールバック無効）、`language="ja"`、タイムスタンプ無し |
| 音声 | [Google FLEURS](https://huggingface.co/datasets/google/fleurs) `ja_jp` **test**（CC-BY-4.0）の 10 クリップ・合計 **70.2 秒**（`test.tsv` の先頭から、長さ 6.0〜7.5 秒の行を順に 10 件。FLEURS の最短クリップは約 6.4 秒のため、クリップ数と総時間を両立する範囲で選定）。クリップ ID と正解文は JSON に保存 |
| 手順 | モデルごとに**新しいサブプロセス**で逐次実行（並列なし）。ウォームアップ 1 回（先頭クリップ、結果は破棄）→ 本計測 1 パス。ピーク RAM はそのサブプロセスの `/proc/self/status` の `VmHWM` |
| CER | **正規化 CER**: NFKC 正規化後、空白と句読点・記号（`、。，．！？!?,.「」『』（）()・…ー` など）を除去して Levenshtein 距離 ÷ 正解文字数（合計 236 文字）。**生 CER**（参考）: NFKC と空白除去のみで句読点は誤りとして数える |

### 結果

| モデル | 容量 | ロード | 推論時間（70.2 秒分） | RTF | 速度 | ピーク RAM | CER（正規化） | CER（句読点込み） |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Cohere Transcribe 2.0 Nano `Q8_0`** | 503.3 MiB | 0.55 s | **32.0 s** | **0.457** | **2.19x** | 596 MiB | **1.69 %** | **3.83 %** |
| **Cohere Transcribe 2.0 Nano `Q4_K_M`** | 319.2 MiB | 0.32 s | 36.0 s | 0.512 | 1.95x | 412 MiB | 2.54 % | 4.60 % |
| Whisper large-v3-turbo `Q5_0` | 547.4 MiB | 1.73 s | 1705 s | 24.3 | 0.04x | 683 MiB | 2.54 % | 8.05 % |
| Kotoba-Whisper v2.0 `Q5_0` | 512.9 MiB | 2.40 s | 1905 s | 27.1 | 0.04x | 633 MiB | 4.66 % | 11.88 % |
| Whisper small `Q5_1` | 181.3 MiB | 0.65 s | 365 s | 5.21 | 0.19x | 377 MiB | 8.47 % | 13.03 % |

- RTF = 推論時間 ÷ 音声時間（小さいほど高速）、速度 = 音声時間 ÷ 推論時間（`x` 倍リアルタイム）。
- Whisper 系モデルは配布元の `ggerganov/whisper.cpp`（small・large-v3-turbo）と `kotoba-tech/kotoba-whisper-v2.0-ggml`（Kotoba）の ggml `.bin` を無変更で使用。

### 認識例（同一クリップ）

| | 正解（FLEURS） | Cohere `Q8_0` | Whisper large-v3-turbo | Whisper small |
|---|---|---|---|---|
| 例 1 | 海の下は薄く、高地の下は厚くなっています。 | 海の下は薄く、高**知**の下は厚くなっています。 | 海の下は薄く、高地の下は**暑**くなっています。 | 海の下は薄く、**港**地の下は**熱**くなっています。 |
| 例 2 | 彼はこの噂を「政治的なおしゃべりと愚かさ」と呼びました。 | 彼はこの噂を政治的なおしゃべりと愚かさと呼びました。 | 彼はこの噂を政治的なおしゃべ**ると**愚かさと呼びました | 彼はこの**大阪**を政治的なおしゃべ**ると**愚かさと呼びました。 |

- **句読点**: Cohere は全クリップで句点・読点を出力しました（引用符は省略）。Whisper small と large-v3-turbo は 10 クリップ中 3 件のみ、Kotoba は 0 件で、句読点込み CER の差はこれが主因です。
- **自然さ**: Whisper large-v3-turbo は「たち」→「達」のような表記ゆれ、Cohere は固有名詞（「スブリングボック」→「スプリングボック」）の綴りゆれが出ました。いずれも正規化 CER では誤りとして数えています。

### 読み取り方と注意点

- **速度の差の主因**: Whisper は入力を常に 30 秒の窓に埋めてエンコードするため、6〜7 秒の短い発話でも 30 秒分の計算が必要です。Whisper small `Q5_1` の 1 クリップ（6.5 秒）では、`transcribe.cpp` の測定でエンコード約 40 秒、CrispASR v0.8.57（whisper.cpp 系ランタイム）でも約 41 秒と同程度で、ランタイム固有の遅さではないことを確認しています。Cohere は実際の音声長に比例して計算します。
- 計測は RAM に余裕のない状態（空きメモリ数百 MB・スワップ使用中）の proot Ubuntu 上で行ったため、絶対値は端末の負荷・温度で変動します（Cohere `Q4_K_M` の同条件 3 回の実行で 31.5〜44.0 s）。上の「実測パフォーマンス」表とも計測時の端末状態が異なります。**モデル間の大小関係（桁違いの速度差）は再現しますが、絶対値は目安**としてください。
- テストセットは 10 クリップ（236 文字）と小規模です。たとえば `Q8_0` と `Q4_K_M` の差は 4 文字 vs 6 文字の誤りにすぎず、統計的に有意とは言えません。また FLEURS は各モデルの学習・評価データに含まれている可能性があります。
- Whisper large-v3-turbo と Kotoba-Whisper はこの端末では 1 クリップあたり約 3 分かかるため、**リアルタイム用途には不向き**です。`-ac`（音声コンテキスト短縮）などの非標準な高速化は、公平性のため使用していません。
- 他のランタイム（例: GPU/NPU 対応）や他の量子化では結果が変わる可能性があります。

### 再現方法

```bash
python3 benchmarks/run_ja_benchmark.py \
  --runtime /path/to/cohere-transcribe-nano/runtime \   # transcribe.cpp v0.6.0 (linux-aarch64) の py/ とネイティブライブラリ
  --cohere-q4 /path/to/cohere-transcribe-2.0-nano-Q4_K_M.gguf \
  --cohere-q8 /path/to/cohere-transcribe-2.0-nano-Q8_0.gguf \
  --work-dir /tmp/ja-bench --out benchmarks/results_pixel8a.json --cleanup
```

標準ライブラリのみで動作し、FLEURS の該当クリップと Whisper モデルを自動ダウンロードします（合計約 1.3 GB、`--cleanup` で作業ディレクトリを削除）。所要時間は本端末で約 1.2 時間（大半は large-v3-turbo と Kotoba）です。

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
