<p align="center">
  <img src="assets/app-icon.webp" width="112" height="112" alt="App icon">
</p>

<h1 align="center">Transcribe 2.0 Mobile JP</h1>

<p align="center">
  <b>オフライン文字起こし</b><br>
  An on-device Japanese voice recorder and transcriber for Android and the browser (PWA)
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <a href="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/build-apk.yml"><img alt="Build Android APK" src="https://github.com/Fukahi/transcribe-2.0-mobile-jp/actions/workflows/build-apk.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="README.md">日本語</a> | English
</p>

---

This app runs Cohere's open-weight speech recognition model
**[Cohere Transcribe 2.0 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)** (450M parameters)
entirely inside your phone or browser. Recording and transcription both happen on the device:
no audio is sent to the cloud and no account is needed. The UI supports Japanese and English, and the app is tuned for Japanese speech.

- **Browser version (PWA, nothing to install)**: https://fukahi.github.io/transcribe-2.0-mobile-jp/
- **Android (APK)**: download a signed APK from [Releases](https://github.com/Fukahi/transcribe-2.0-mobile-jp/releases), or [build it yourself](#building)

> [!NOTE]
> This is an independent, **unofficial** project. It is not affiliated with Cohere, transcribe.cpp or CrispASR.

## Features

- **On-device inference**: audio never leaves the device. After the one-time model download, the app works in airplane mode.
- **Transcribe while you talk**: utterance boundaries are detected and the text is shown during recording; when you stop, the whole recording is finalized with timestamps (token-level for Japanese). VAD is **Silero VAD v6.2** in the Android app and a simpler RMS (volume) energy-based VAD in the PWA.
- **Recording screen**: waveform on top and the live transcript below, with pause and discard.
- **Recordings list**: each card shows a timeline bar of the speech segments; full-text search over titles and transcripts.
- **Detail screen**: shows the transcript and a playback bar. In the **Android app**, tapping a token of the transcript (a word-like unit) plays from that point, and the current position is highlighted during playback. The **PWA** detail view shows the transcript as plain text and you move through the audio with the seek bar (no tap-to-seek or highlighting).
- **Import audio files**: transcribe existing wav / mp3 / m4a and other files. On Android the app also accepts "Share" and "Open with" from other apps.
- **Export**: copy or share the transcript, or copy it as SRT subtitles.
- **Clean / Verbatim mode (Android app only)**: switch in settings between a cleaned-up transcript (fillers removed) and a verbatim one that keeps hesitations. The PWA has no such switch.
- **Model switching**: download and switch between a smaller Q4 model and a more accurate Q8_0 model from inside the app.

## Privacy

- Recordings and transcripts are stored only on the device (app-private storage on Android; IndexedDB / OPFS in the browser).
- The only network traffic is downloading model files from Hugging Face, and every downloaded file is verified with SHA-256.
- On Android, app data is excluded from cloud backup and device-to-device transfer (`allowBackup="false"`).
- No analytics, advertising or tracking SDKs.
- See the [privacy policy](PRIVACY.md#english) for details, including the access information GitHub Pages receives when you open the browser version.

## Requirements

| | Requirement |
|---|---|
| Android | Android 9 (API 28) or later on an **arm64-v8a** device whose CPU supports `armv8.2-a+dotprod+fp16` (the native code is built with `-march=armv8.2-a+dotprod+fp16`, so older ARMv8.0 / v8.1 CPUs are not supported); about 0.5–1 GB of free storage for models |
| Browser (PWA) | A modern browser with WebAssembly support (Chrome, Edge, or Firefox on desktop/Android recommended; environments without `SharedArrayBuffer` / cross-origin isolation automatically fall back to 1-thread compatibility mode); about 300–500 MB of free storage for models |

## Known limitations

- The Android app runs only on **arm64-v8a** devices with a CPU that supports `armv8.2-a+dotprod+fp16` (not on x86_64, 32-bit or older ARM CPUs).
- The first run needs a model download of roughly 270–500 MB.
- The UI is available in Japanese and English; the app is tuned primarily for Japanese speech, so other languages are less thoroughly tested.
- Inference runs on the CPU only (no GPU / NPU).
- The model itself does not stream, so the text shown while recording is transcribed per detected utterance and may differ from the final result after you stop.
- Japanese timestamps are per token, not per word. The model's authors have evaluated timestamp accuracy only for English, French and Dutch (see the [model card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)).
- **Recordings are not backed up, and there is no audio export yet.** To protect privacy, recordings are excluded from device backup and device-to-device transfer. They are lost for good if the device breaks, you switch devices or uninstall the app (or, for the browser version, if the site data is cleared or the browser evicts it, for example when storage runs low). Transcripts can be kept by copying or sharing them. For important recordings, also record with another recorder app.

## Engines and models

| Platform | Inference engine | Q4 | Q8_0 |
|---|---|---:|---:|
| Android | [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (ggml / C++, via JNI) | `Q4_K_M` 319 MB | 503 MB |
| PWA | WebAssembly build of [CrispASR](https://github.com/CrispStrobe/CrispASR) | `Q4_K` 270.5 MB | 481.1 MB |

In the browser version:

- **4 threads, low heap**: CrispASR is built with `proxy-to-pthread`, so inference never blocks the UI.
- **RMS energy-based VAD / silence trimming**: leading and trailing silence is removed (20 ms-frame RMS) before inference to cut waiting time. This is a simpler implementation than the Android app's Silero VAD.
- **Per-utterance look-ahead**: while recording, each finished utterance is transcribed in the background, so there is almost no wait after you press stop.
- **Delivery and storage**: the app shell (HTML / JS) and the WASM runtime are fetched from GitHub Pages. Downloaded models are stored in the browser's OPFS, with the Cache API as a fallback when OPFS is unavailable.
- Add it to your home screen to launch it like an app.

### Measured performance (Android / Google Pixel 8a, Tensor G3, CPU only)

| Model | Size | Threads | Time for 10 s of audio | RTF | Peak RAM |
|---|---:|---:|---:|---:|---:|
| `Q4_K_M` (recommended) | 319 MB | 4 | 2.35 s | 0.235 (4.26× real time) | ~545 MB |
| `Q8_0` | 503 MB | 4 | 3.16 s | 0.315 (3.17× real time) | ~764 MB |

## Whisper-family comparison benchmark

A comparison of Cohere Transcribe 2.0 Nano against ggml-quantized Whisper-family models on the same device, with the same runtime, the same audio and the same scoring (Japanese, greedy decoding). The reproduction script is [`benchmarks/run_ja_benchmark.py`](benchmarks/run_ja_benchmark.py) and the raw data is in [`benchmarks/results_pixel8a.json`](benchmarks/results_pixel8a.json).

### Setup

| Item | Details |
|---|---|
| Device | Google Pixel 8a (Tensor G3 / ARM64 / 8 GB RAM), CPU only, **4 threads** |
| Runtime | **Identical for all models**: `transcribe.cpp` v0.6.0 (`libtranscribe.so` + ggml `libggml-cpu-armv8.6_2.so`, `backend=cpu`). `transcribe.cpp` can load Whisper `.bin` files directly, so every model runs on the same inference stack |
| Decoding | Greedy (Whisper with `temperature=0` and temperature fallback disabled), `language="ja"`, no timestamps |
| Audio | 10 clips from [Google FLEURS](https://huggingface.co/datasets/google/fleurs) `ja_jp` **test** (CC-BY-4.0), **70.2 s** in total (the first 10 rows of `test.tsv` that are 6.0–7.5 s long; FLEURS' shortest clip is about 6.4 s, so the range was chosen to balance clip count and total duration). Clip IDs and reference transcripts are stored in the JSON |
| Procedure | Each model runs sequentially in a **fresh subprocess** (no parallelism): one warm-up pass (first clip, result discarded), then one measured pass. Peak RAM is `VmHWM` from `/proc/self/status` of that subprocess |
| CER | **Normalized CER**: after NFKC normalization, whitespace and punctuation/symbols (`、。，．！？!?,.「」『』（）()・…ー`, etc.) are removed, then Levenshtein distance ÷ number of reference characters (236 in total). **Punctuated CER** (for reference): only NFKC and whitespace removal, so punctuation differences count as errors |

### Results

| Model | Size | Load | Inference time (70.2 s of audio) | RTF | Speed | Peak RAM | CER (normalized) | CER (punctuated) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Cohere Transcribe 2.0 Nano `Q8_0`** | 503.3 MiB | 0.55 s | **32.0 s** | **0.457** | **2.19x** | 596 MiB | **1.69 %** | **3.83 %** |
| **Cohere Transcribe 2.0 Nano `Q4_K_M`** | 319.2 MiB | 0.32 s | 36.0 s | 0.512 | 1.95x | 412 MiB | 2.54 % | 4.60 % |
| Whisper large-v3-turbo `Q5_0` | 547.4 MiB | 1.73 s | 1705 s | 24.3 | 0.04x | 683 MiB | 2.54 % | 8.05 % |
| Kotoba-Whisper v2.0 `Q5_0` | 512.9 MiB | 2.40 s | 1905 s | 27.1 | 0.04x | 633 MiB | 4.66 % | 11.88 % |
| Whisper small `Q5_1` | 181.3 MiB | 0.65 s | 365 s | 5.21 | 0.19x | 377 MiB | 8.47 % | 13.03 % |

- RTF = inference time ÷ audio duration (lower is faster); Speed = audio duration ÷ inference time (`x` times real time).
- The Whisper-family models are the unmodified ggml `.bin` files from `ggerganov/whisper.cpp` (small, large-v3-turbo) and `kotoba-tech/kotoba-whisper-v2.0-ggml` (Kotoba).

> [!NOTE]
> The speeds were measured in a proot environment with little free RAM (swap in use). The Whisper models in particular may run slower here than in a typical whisper.cpp setup, and the cause was not isolated. Treat the speed numbers as rough guides (see "How to read this and caveats" below).

### Sample transcripts (same clips)

| | Reference (FLEURS) | Cohere `Q8_0` | Whisper large-v3-turbo | Whisper small |
|---|---|---|---|---|
| Ex. 1 | 海の下は薄く、高地の下は厚くなっています。 | 海の下は薄く、高**知**の下は厚くなっています。 | 海の下は薄く、高地の下は**暑**くなっています。 | 海の下は薄く、**港**地の下は**熱**くなっています。 |
| Ex. 2 | 彼はこの噂を「政治的なおしゃべりと愚かさ」と呼びました。 | 彼はこの噂を政治的なおしゃべりと愚かさと呼びました。 | 彼はこの噂を政治的なおしゃべ**ると**愚かさと呼びました | 彼はこの**大阪**を政治的なおしゃべ**ると**愚かさと呼びました。 |

- **Punctuation**: Cohere emitted full stops and commas on every clip (quotation marks were omitted). Whisper small and large-v3-turbo did so on only 3 of 10 clips and Kotoba on none, which is the main reason for the gap in punctuated CER.
- **Naturalness**: Whisper large-v3-turbo showed orthographic variants such as「たち」→「達」, and Cohere showed spelling variants of proper nouns (「スブリングボック」→「スプリングボック」). Both count as errors in the normalized CER.

### How to read this and caveats

- **Main cause of the speed gap**: Whisper always pads its input to a 30-second window before encoding, so even a 6–7 s utterance costs 30 s worth of computation. For a single 6.5 s clip with Whisper small `Q5_1`, encoding took about 40 s as measured with `transcribe.cpp` and about 41 s with CrispASR v0.8.57 (a whisper.cpp-based runtime). Both are ggml-based, however, so slowness caused by ggml kernels or the measurement environment has not been separated out. Cohere's computation scales with the actual audio length.
- Measurements were taken in a proot Ubuntu environment with little free RAM (a few hundred MB free, swap in use), so absolute values vary with device load and temperature (three runs of Cohere `Q4_K_M` under the same conditions took 31.5–44.0 s). The device state also differed from the one used for the "Measured performance" table above. Only Cohere `Q4_K_M` was measured several times under the same conditions; every other model was measured once. **Treat both the absolute values and the ratios between models as approximate.**
- The test set is small (10 clips, 236 characters). For example, the gap between `Q8_0` and `Q4_K_M` is 4 vs. 6 character errors, which is not statistically significant. FLEURS may also be part of the training or evaluation data of some models.
- Whisper large-v3-turbo and Kotoba-Whisper took about 3 minutes per clip in this measurement. Non-standard speed-ups such as `-ac` (audio context shortening) were not used, for fairness.
- Results may differ with other runtimes (e.g. GPU/NPU-enabled ones) or other quantizations.

### Reproducing

```bash
python3 benchmarks/run_ja_benchmark.py \
  --runtime /path/to/cohere-transcribe-nano/runtime \   # py/ and native libraries of transcribe.cpp v0.6.0 (linux-aarch64)
  --cohere-q4 /path/to/cohere-transcribe-2.0-nano-Q4_K_M.gguf \
  --cohere-q8 /path/to/cohere-transcribe-2.0-nano-Q8_0.gguf \
  --work-dir /tmp/ja-bench --out benchmarks/results_pixel8a.json --cleanup
```

It uses only the standard library and automatically downloads the FLEURS clips and the Whisper models (about 1.3 GB in total; `--cleanup` removes the work directory). It takes about 1.2 hours on this device (mostly large-v3-turbo and Kotoba).

## Building

### Android

Prerequisites: JDK 17+, Android SDK (Platform 35), Android NDK `27.2.12479018`, CMake `3.22.1`.

```bash
git clone https://github.com/Fukahi/transcribe-2.0-mobile-jp.git
cd transcribe-2.0-mobile-jp
mkdir -p third_party
git clone --depth 1 --branch v0.6.0 --recurse-submodules --shallow-submodules \
  https://github.com/handy-computer/transcribe.cpp.git third_party/transcribe.cpp
./gradlew assembleDebug    # app/build/outputs/apk/debug/app-debug.apk
```

The **Build Android APK** GitHub Actions workflow also builds an `arm64-v8a` APK: every push to `main`
uploads a debug build as a workflow artifact, and every `v*` tag publishes a signed APK to Releases.

### Browser (PWA)

`pwa/` is plain static files with no build step. See [CONTRIBUTING.md](CONTRIBUTING.md#pwa) for how to fetch the
CrispASR WASM runtime and run it locally. Changes to `pwa/` on `main` are deployed to GitHub Pages automatically.

### Tests

```bash
npm test   # unit tests for the PWA's VAD / silence trimming (Node.js 20+, no dependencies)
```

## Contributing

Issues and pull requests are welcome, in English or Japanese. Please read [CONTRIBUTING.md](CONTRIBUTING.md)
and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Disclaimer

- This software is provided "AS IS" under the Apache License 2.0, without warranties or conditions of any kind. The developer is not liable for any damages arising from its use (see sections 7 and 8 of the [LICENSE](LICENSE)).
- Transcripts can contain errors. Always check against the original audio when accuracy matters, for example in medical, legal or journalistic use.
- When recording or transcribing other people, follow the applicable laws and etiquette, such as getting their consent.

## License and acknowledgements

The source code of this app is licensed under the [Apache License 2.0](LICENSE).

Software and models used (details and full license texts in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)):

- Speech recognition model: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) (Apache-2.0)
  - GGUF conversions: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) (Android), [cstr/cohere-transcribe-2.0-nano-GGUF](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF) (PWA), both Apache-2.0
- Inference engines: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT, includes ggml), [CrispStrobe/CrispASR](https://github.com/CrispStrobe/CrispASR) (MIT)
- VAD: [Silero VAD v6.2](https://github.com/snakers4/silero-vad) (MIT; GGUF: [handy-computer/silero-vad-v6.2-gguf](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf))

Model weights are not included in this repository or in the APK; they are downloaded directly from Hugging Face when you choose a model in the app.
