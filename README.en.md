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
no audio is sent to the cloud and no account is needed. The UI is in Japanese and the app is tuned for Japanese speech.

- **Browser version (PWA, nothing to install)**: https://fukahi.github.io/transcribe-2.0-mobile-jp/
- **Android (APK)**: will be published on [Releases](https://github.com/Fukahi/transcribe-2.0-mobile-jp/releases) (first release in preparation); for now, [build it yourself](#building)

> [!NOTE]
> This is an independent, **unofficial** project. It is not affiliated with Cohere, transcribe.cpp or CrispASR.

## Features

- **On-device inference**: audio never leaves the device. After the one-time model download, the app works in airplane mode.
- **Transcribe while you talk**: Silero VAD v6.2 detects utterance boundaries and shows text during recording; when you stop, the whole recording is finalized with timestamps (token-level for Japanese).
- **Recording screen**: waveform on top and the live transcript below, with pause and discard.
- **Recordings list**: each card shows a timeline bar of the speech segments; full-text search over titles and transcripts.
- **Detail screen**: tap the transcript to play from that point; the current position is highlighted during playback.
- **Import audio files**: transcribe existing wav / mp3 / m4a and other files. On Android the app also accepts "Share" and "Open with" from other apps.
- **Export**: copy or share the transcript, or copy it as SRT subtitles.
- **Clean mode**: switch between a cleaned-up transcript (fillers removed) and a verbatim one.
- **Model switching**: download and switch between a smaller Q4 model and a more accurate Q8_0 model from inside the app.

## Privacy

- Recordings and transcripts are stored only on the device (app-private storage on Android; IndexedDB / OPFS in the browser).
- The only network traffic is downloading model files from Hugging Face, and every downloaded file is verified with SHA-256.
- On Android, app data is excluded from cloud backup and device-to-device transfer (`allowBackup="false"`).
- No analytics, advertising or tracking SDKs.

## Requirements

| | Requirement |
|---|---|
| Android | Android 9 (API 28) or later on an **arm64-v8a** device; about 0.5–1 GB of free storage for models |
| Browser (PWA) | A browser with Service Worker, WebAssembly threads (SharedArrayBuffer / cross-origin isolation) and OPFS support; about 300–500 MB of free storage for models |

## Known limitations

- The Android app runs only on **arm64-v8a** devices (not on x86_64 or 32-bit devices).
- The first run needs a model download of roughly 270–500 MB.
- The UI is Japanese only.
- Inference runs on the CPU only (no GPU / NPU).
- The model itself does not stream, so the text shown while recording is transcribed per detected utterance and may differ from the final result after you stop.
- Japanese timestamps are per token, not per word. The model's authors have evaluated timestamp accuracy only for English, French and Dutch (see the [model card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)).

## Engines and models

| Platform | Inference engine | Q4 | Q8_0 |
|---|---|---:|---:|
| Android | [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (ggml / C++, via JNI) | `Q4_K_M` 319 MB | 503 MB |
| PWA | WebAssembly build of [CrispASR](https://github.com/CrispStrobe/CrispASR) | `Q4_K` 270.5 MB | 481.1 MB |

In the browser version:

- **4 threads, low heap**: CrispASR is built with `proxy-to-pthread`, so inference never blocks the UI.
- **Silence trimming**: leading and trailing silence is removed before inference to cut waiting time.
- **Per-utterance look-ahead**: while recording, each finished utterance is transcribed in the background, so there is almost no wait after you press stop.
- Add it to your home screen to launch it like an app.

### Measured performance (Android / Google Pixel 8a, Tensor G3, CPU only)

| Model | Size | Threads | Time for 10 s of audio | RTF | Peak RAM |
|---|---:|---:|---:|---:|---:|
| `Q4_K_M` (recommended) | 319 MB | 4 | 2.35 s | 0.235 (4.26× real time) | ~545 MB |
| `Q8_0` | 503 MB | 4 | 3.16 s | 0.315 (3.17× real time) | ~764 MB |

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

## License and acknowledgements

The source code of this app is licensed under the [Apache License 2.0](LICENSE).

Software and models used (details and full license texts in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)):

- Speech recognition model: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) (Apache-2.0)
  - GGUF conversions: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) (Android), [cstr/cohere-transcribe-2.0-nano-GGUF](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF) (PWA), both Apache-2.0
- Inference engines: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT, includes ggml), [CrispStrobe/CrispASR](https://github.com/CrispStrobe/CrispASR) (MIT)
- VAD: [Silero VAD v6.2](https://github.com/snakers4/silero-vad) (MIT; GGUF: [handy-computer/silero-vad-v6.2-gguf](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf))

Model weights are not included in this repository or in the APK; they are downloaded directly from Hugging Face when you choose a model in the app.
