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
- **Android 版（APK）**: [Releases](https://github.com/Fukahi/transcribe-2.0-mobile-jp/releases) から署名済み APK をダウンロードできます（[自分でビルド](#ビルド方法)することもできます）

> [!NOTE]
> これは個人による**非公式**プロジェクトです。Cohere、transcribe.cpp、CrispASR の各プロジェクトとは関係ありません。

## 主な機能

- **端末内だけで推論**: 音声データを外部サーバーに送りません。初回にモデルをダウンロードしたあとは機内モードでも動きます。
- **話しながら文字起こし**: 発話の区切りを検出し、録音中に文字起こしを表示します。停止後に全体を確定し、タイムスタンプ（日本語ではトークン単位）を付けます。VAD は Android 版が **Silero VAD v6.2**、PWA 版が RMS（音量）エネルギーに基づく簡易 VAD です。
- **録音画面**: 波形とリアルタイムの文字起こしを上下に並べて表示します。一時停止・破棄にも対応。
- **録音一覧**: 録音ごとのカードに発話区間のタイムラインバーを表示。タイトルと本文を全文検索できます。
- **詳細画面**: 文字起こし結果と再生バーを表示します。**Android 版**は、文字起こしのトークン（単語に近い単位）をタップするとその位置から再生でき、再生中の箇所もハイライトされます。**PWA 版**の詳細画面は、本文をプレーンテキストで表示し、再生バーで位置を移動します（タップシーク・ハイライトなし）。
- **音声ファイルの取り込み**: wav / mp3 / m4a などの既存ファイルを文字起こしできます。Android では他アプリからの「共有」「アプリで開く」にも対応しています。
- **出力**: 本文のコピー・共有、SRT 字幕形式でのコピー。
- **整文（Clean）／逐語（Verbatim）モード（Android 版のみ）**: フィラーを除いた読みやすい文章と、言い淀みを残した逐語的な文章を設定で切り替えられます。PWA 版にはこの切り替えはありません。
- **モデルの切り替え**: 軽量な Q4 系と高精度な Q8_0 をアプリ内でダウンロード・切り替えできます。

## プライバシー

- 録音・文字起こし結果は端末内（Android はアプリ専用領域、PWA はブラウザの IndexedDB / OPFS）にだけ保存されます。
- ネットワーク通信は、モデルファイルを Hugging Face からダウンロードするときだけです。ダウンロードしたファイルは SHA-256 で検証します。
- Android 版はクラウドバックアップとデバイス間転送の対象からアプリのデータを外しています（`allowBackup="false"`）。
- 解析・広告・トラッキングの SDK は入っていません。
- 詳しくは[プライバシーポリシー](PRIVACY.md)を見てください（ブラウザ版を開いたときに GitHub Pages が受け取るアクセス情報などについても書いています）。

## 動作要件

| | 要件 |
|---|---|
| Android | Android 9（API 28）以上、**arm64-v8a** の端末（CPU は `armv8.2-a+dotprod+fp16` 命令をサポートしている必要があります。ネイティブ部分を `-march=armv8.2-a+dotprod+fp16` でビルドしているため、それより古い ARMv8.0 / v8.1 系の CPU では動作しません）。モデル用に 0.5〜1 GB 程度の空き容量 |
| ブラウザ（PWA） | WebAssembly に対応した最新ブラウザ（PC / Android の Chrome・Edge・Firefox を推奨。`SharedArrayBuffer` / クロスオリジン分離が使えない環境では 1 スレッド互換モードに自動フォールバックします）。モデル用に 300〜500 MB 程度の空き容量 |

## 既知の制約

- Android 版は **arm64-v8a** かつ `armv8.2-a+dotprod+fp16` 対応 CPU の端末専用です（x86_64 や 32 bit の端末、古い ARM CPU では動きません）。
- 最初にモデルのダウンロード（約 270〜500 MB）が必要です。
- 画面表示は日本語と英語に対応しています（日本語の音声向けに調整しているため、英語など他言語の精度は日本語ほど検証していません）。
- 推論は CPU だけで行います（GPU / NPU は使っていません）。
- モデル自体はストリーミングに対応していないため、録音中の表示は発話の区切りごとの文字起こしです。停止後に確定する結果とは異なることがあります。
- 日本語のタイムスタンプは単語ではなくトークン単位です。モデル提供元が時刻の精度を評価しているのは英語・フランス語・オランダ語だけです（[モデルカード](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)）。
- **録音はバックアップされず、音声ファイルを書き出す機能もまだありません。** プライバシー保護のため、録音は端末のバックアップや機種変更時のデータ移行の対象から外しています。そのため、故障・機種変更・アンインストール（ブラウザ版ではサイトデータの削除や、容量不足などでブラウザがデータを消した場合）で録音は失われ、元に戻せません。文字起こし結果はコピー・共有で残せます。大事な録音は、ほかのレコーダーでも同時に録っておくことをおすすめします。

## エンジンとモデル

| プラットフォーム | 推論エンジン | Q4 系 | Q8_0 |
|---|---|---:|---:|
| Android | [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)（ggml / C++、JNI 経由） | `Q4_K_M` 319 MB | 503 MB |
| PWA | [CrispASR](https://github.com/CrispStrobe/CrispASR) の WebAssembly ビルド | `Q4_K` 270.5 MB | 481.1 MB |

ブラウザ版について:

- **4 スレッド・低ヒープ構成**: CrispASR を `proxy-to-pthread` でビルドし、UI を止めずに推論します。
- **RMS エネルギーベースの VAD・無音トリム**: 20 ms フレームの RMS（音量）から先頭と末尾の無音を除いてから推論するので、待ち時間が短くなります（Android 版の Silero VAD とは別の簡易実装です）。
- **発話ごとの先読み**: 録音中、発話の区切りごとに先に文字起こしを進めておくため、停止後の待ち時間がほとんどありません。
- **配信と保存**: アプリ本体（HTML / JS）と WASM ランタイムは GitHub Pages から取得します。ダウンロードしたモデルはブラウザの OPFS に保存し、OPFS が使えない場合は Cache API にフォールバックします。
- ホーム画面に追加すると、アプリのように起動できます。

### 実測パフォーマンス（Android / Google Pixel 8a、Tensor G3、CPU のみ）

| モデル | 容量 | スレッド | 10 秒の音声の推論時間 | RTF（速度） | ピーク RAM |
|---|---:|---:|---:|---:|---:|
| `Q4_K_M`（推奨） | 319 MB | 4 | 2.35 s | 0.235（4.26 倍速） | ~545 MB |
| `Q8_0` | 503 MB | 4 | 3.16 s | 0.315（3.17 倍速） | ~764 MB |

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

> [!NOTE]
> 速度は、RAM に余裕のない proot 環境（スワップ使用中）で計測した値です。特に Whisper 系は、一般的な whisper.cpp の実行環境より遅く出ている可能性があり、原因の切り分けはできていません。速度の数値は参考値として扱ってください（詳しくは「読み取り方と注意点」）。

### 認識例（同一クリップ）

| | 正解（FLEURS） | Cohere `Q8_0` | Whisper large-v3-turbo | Whisper small |
|---|---|---|---|---|
| 例 1 | 海の下は薄く、高地の下は厚くなっています。 | 海の下は薄く、高**知**の下は厚くなっています。 | 海の下は薄く、高地の下は**暑**くなっています。 | 海の下は薄く、**港**地の下は**熱**くなっています。 |
| 例 2 | 彼はこの噂を「政治的なおしゃべりと愚かさ」と呼びました。 | 彼はこの噂を政治的なおしゃべりと愚かさと呼びました。 | 彼はこの噂を政治的なおしゃべ**ると**愚かさと呼びました | 彼はこの**大阪**を政治的なおしゃべ**ると**愚かさと呼びました。 |

- **句読点**: Cohere は全クリップで句点・読点を出力しました（引用符は省略）。Whisper small と large-v3-turbo は 10 クリップ中 3 件のみ、Kotoba は 0 件で、句読点込み CER の差はこれが主因です。
- **自然さ**: Whisper large-v3-turbo は「たち」→「達」のような表記ゆれ、Cohere は固有名詞（「スブリングボック」→「スプリングボック」）の綴りゆれが出ました。いずれも正規化 CER では誤りとして数えています。

### 読み取り方と注意点

- **速度の差の主因**: Whisper は入力を常に 30 秒の窓に埋めてエンコードするため、6〜7 秒の短い発話でも 30 秒分の計算が必要です。Whisper small `Q5_1` の 1 クリップ（6.5 秒）では、`transcribe.cpp` の測定でエンコード約 40 秒、CrispASR v0.8.57（whisper.cpp 系ランタイム）でも約 41 秒と同程度でした。ただし両者とも ggml ベースのため、ggml のカーネルや計測環境に起因する遅さまでは切り分けられていません。Cohere は実際の音声長に比例して計算します。
- 計測は RAM に余裕のない状態（空きメモリ数百 MB・スワップ使用中）の proot Ubuntu 上で行ったため、絶対値は端末の負荷・温度で変動します（Cohere `Q4_K_M` の同条件 3 回の実行で 31.5〜44.0 s）。上の「実測パフォーマンス」表とも計測時の端末状態が異なります。同じ条件で複数回計測したのは Cohere `Q4_K_M` だけで、ほかのモデルは 1 回ずつの計測です。**絶対値も、モデル間の倍率も目安**としてください。
- テストセットは 10 クリップ（236 文字）と小規模です。たとえば `Q8_0` と `Q4_K_M` の差は 4 文字 vs 6 文字の誤りにすぎず、統計的に有意とは言えません。また FLEURS は各モデルの学習・評価データに含まれている可能性があります。
- Whisper large-v3-turbo と Kotoba-Whisper は、この計測では 1 クリップあたり約 3 分かかりました。`-ac`（音声コンテキスト短縮）などの非標準な高速化は、公平性のため使用していません。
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

## 免責事項

- このソフトウェアは Apache License 2.0 に基づき「現状のまま」提供され、明示・黙示を問わず一切の保証はありません。利用によって生じた損害について、開発者は責任を負いません（詳しくは [LICENSE](LICENSE) の第 7 条・第 8 条）。
- 文字起こし結果には誤りが含まれることがあります。医療・法律・報道など正確さが重要な用途では、必ず元の音声で確認してください。
- 他人の会話を録音・文字起こしするときは、相手の同意を得るなど、法令とマナーを守って使ってください。

## ライセンス・謝辞

このアプリのソースコードは [Apache License 2.0](LICENSE) で公開しています。

使用しているソフトウェアとモデル（詳細とライセンス全文は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）:

- 音声認識モデル: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)（Apache-2.0）
  - GGUF 変換: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf)（Android 版）、[cstr/cohere-transcribe-2.0-nano-GGUF](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF)（PWA 版）（いずれも Apache-2.0）
- 推論エンジン: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)（MIT、ggml を含む）、[CrispStrobe/CrispASR](https://github.com/CrispStrobe/CrispASR)（MIT）
- VAD: [Silero VAD v6.2](https://github.com/snakers4/silero-vad)（MIT、GGUF: [handy-computer/silero-vad-v6.2-gguf](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf)）

モデルの重みはこのリポジトリにも APK にも含まれていません。アプリ内で選んだときに Hugging Face から直接ダウンロードされます。
