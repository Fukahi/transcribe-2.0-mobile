# Third-party notices / サードパーティ ライセンス

このリポジトリのソースコードは [Apache License 2.0](LICENSE) で提供されます。
ビルド成果物（Android APK / PWA）は以下のサードパーティ コンポーネントを同梱、または実行時にダウンロードします。
各コンポーネントはそれぞれのライセンスに従います。

The source code in this repository is licensed under the [Apache License 2.0](LICENSE).
The build outputs (Android APK and the PWA) bundle, or download at runtime, the third-party
components below. Each component is governed by its own license.

## 1. Bundled in the Android APK

| Component | Version / pin | License | How it is used |
|---|---|---|---|
| [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) | v0.6.0 (`fcdf11ce`) | MIT | Native ASR inference, statically linked into `libtranscribe_jni.so` |
| [ggml](https://github.com/ggml-org/ggml) (vendored in transcribe.cpp) | see transcribe.cpp `ggml/UPSTREAM` | MIT | Tensor library used by transcribe.cpp |
| [Silero VAD](https://github.com/snakers4/silero-vad) post-processing (vendored in transcribe.cpp) | 6.2.3 | MIT | VAD segmentation logic |
| [miniz](https://github.com/richgel999/miniz) (vendored in transcribe.cpp) | see transcribe.cpp `src/third_party/miniz/UPSTREAM` | MIT | Compression-ratio heuristic |
| [LLVM libc++](https://libcxx.llvm.org/) (`libc++_shared.so`, from the Android NDK) | NDK r27c | Apache-2.0 WITH LLVM-exception | C++ standard library runtime |
| [Kotlin](https://kotlinlang.org/) stdlib, [kotlinx.coroutines](https://github.com/Kotlin/kotlinx.coroutines), [kotlinx.serialization](https://github.com/Kotlin/kotlinx.serialization) | see `app/build.gradle.kts` | Apache-2.0 | App runtime |
| [AndroidX](https://developer.android.com/jetpack/androidx) / [Jetpack Compose](https://developer.android.com/jetpack/compose) / Material 3 / Material Icons | see `app/build.gradle.kts` | Apache-2.0 | UI and app framework |

## 2. Served by the PWA (GitHub Pages)

| Component | Version / pin | License | How it is used |
|---|---|---|---|
| [CrispASR](https://github.com/CrispStrobe/CrispASR) WebAssembly build | v0.8.57 (`328e046a`) | MIT | In-browser ASR runtime (`pwa/wasm/libwhisper.{js,wasm}`) |

The deployed PWA ships CrispASR's own `LICENSE` and `THIRD_PARTY_NOTICES.txt` next to the
WASM files (`wasm/LICENSE`, `wasm/THIRD_PARTY_NOTICES.txt`); those files list the components
CrispASR itself incorporates (ggml, llamafile/sgemm and others).

## 3. Model weights downloaded at runtime (not redistributed in this repository)

モデルの重みはこのリポジトリにも APK にも含まれていません。ユーザーがアプリ内で選択したときに Hugging Face から直接ダウンロードされます。

Model weights are **not** included in this repository or in the APK. They are downloaded
directly from Hugging Face when the user chooses to.

| Model | Source | License |
|---|---|---|
| Cohere Transcribe 2.0 Nano (original weights) | [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) | Apache-2.0 |
| GGUF conversion used by the Android app (`Q4_K_M`, `Q8_0`) | [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) | Apache-2.0 |
| GGUF conversion used by the PWA (`q4_k`, `q8_0`) | [cstr/cohere-transcribe-2.0-nano-GGUF](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF) | Apache-2.0 |
| Silero VAD v6.2 (GGUF) | [handy-computer/silero-vad-v6.2-gguf](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf) | MIT |

## 4. Benchmark data and models (`benchmarks/`)

`benchmarks/run_ja_benchmark.py` downloads the following at run time; none of the model
weights are redistributed in this repository.

| Item | Source | License | Notes |
|---|---|---|---|
| FLEURS `ja_jp` test split | [google/fleurs](https://huggingface.co/datasets/google/fleurs) | CC-BY-4.0 | The reference transcripts of the 10 clips used are reproduced (unmodified) in `benchmarks/results_pixel8a.json` and in the README examples. FLEURS © Google, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). |
| Whisper small / large-v3-turbo (ggml) | [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) | MIT | Downloaded by the script only |
| Kotoba-Whisper v2.0 (ggml) | [kotoba-tech/kotoba-whisper-v2.0-ggml](https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0-ggml) | Apache-2.0 | Downloaded by the script only |

---

## License texts

### transcribe.cpp

```
MIT License

Copyright (c) 2026 The transcribe.cpp authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### ggml

```
MIT License

Copyright (c) 2023-2026 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Silero VAD

```
MIT License

Copyright (c) 2020-present Silero Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### miniz

```
Copyright 2013-2014 RAD Game Tools and Valve Software
Copyright 2010-2014 Rich Geldreich and Tenacious Software LLC

All Rights Reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### CrispASR

```
MIT License

Copyright (c) 2023-2026 The ggml authors
Copyright (c) 2020-present Silero Team (Silero timestamp postprocessing in src/core/index_echo_windows.h)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

CrispASR's own third-party notices (ggml, llamafile/sgemm, ...) are shipped with the PWA as
`wasm/THIRD_PARTY_NOTICES.txt`.

### Apache License 2.0 components

Kotlin, kotlinx.coroutines, kotlinx.serialization, AndroidX, Jetpack Compose, Material
Components, LLVM libc++ (with the LLVM exception) and the Cohere Transcribe 2.0 Nano model weights (including their GGUF
conversions) are licensed under the Apache License, Version 2.0. The full license text is
identical to this repository's [`LICENSE`](LICENSE) file and is also available at
https://www.apache.org/licenses/LICENSE-2.0.
