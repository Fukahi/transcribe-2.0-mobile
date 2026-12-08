// Dedicated Web Worker running CrispASR v0.8.57 WebAssembly (cohere_v2)
// Runs completely off the main thread so waveform/UI stays 60fps smooth.

if (self.name === "em-pthread") {
  // Safety net: if a browser ever spawns this script URL as an Emscripten pthread,
  // delegate directly to libwhisper.js which detects globalThis.name === "em-pthread".
  importScripts("./wasm/libwhisper.js");
} else {
  let wasmModule = null;
  let loadedModelKey = null;
  let activeThreads = 1;
  let recentLogs = [];
  const WORKER_BUILD = "v9";
  let nestedWorkersSpawned = 0;

  // Diagnostics: count nested Workers (Emscripten pthreads) created from this worker.
  // CrispASR v0.8.57 can spawn hidden pthreads (mel extractor, ggml CPU fallback) that
  // deadlock browser workers, so we surface this number in every diagnostic message.
  if (typeof self.Worker === "function") {
    try {
      const NativeWorker = self.Worker;
      class CountingWorker extends NativeWorker {
        constructor(...args) {
          super(...args);
          nestedWorkersSpawned++;
        }
      }
      self.Worker = CountingWorker;
    } catch (e) {
      // Instrumentation is best-effort only
    }
  }

  function heapMiB() {
    try {
      const h = wasmModule && wasmModule.HEAPU8;
      return h ? Math.round(h.byteLength / 1048576) : 0;
    } catch {
      return 0;
    }
  }

  function post(type, payload = {}) {
    self.postMessage({ type, ...payload });
  }

  function pushLog(txt) {
    const s = String(txt || "").trim();
    if (!s) return;
    recentLogs.push(s);
    if (recentLogs.length > 25) recentLogs.shift();
  }

  async function initWasm() {
    if (wasmModule) return wasmModule;
    post("status", { message: "WASM 推論エンジンを初期化中..." });
    const wasmBase = new URL("./wasm/", self.location.href).href;
    importScripts(wasmBase + "libwhisper.js");
    wasmModule = await whisper_factory({
      locateFile: (file) => wasmBase + file,
      // Belt and braces with the libwhisper.js patch: force serial mel extraction
      ENV: { CRISPASR_MEL_SERIAL: "1" },
      print: (txt) => pushLog(txt),
      printErr: (txt) => {
        pushLog(txt);
        if (/error|fail|abort/i.test(String(txt))) {
          console.warn("[WASM]", txt);
        }
      }
    });
    return wasmModule;
  }

  async function openModel(modelKey, fileName, bytesBuffer, nThreads) {
    const mod = await initWasm();
    if (loadedModelKey === modelKey && activeThreads === nThreads) {
      post("modelReady", {
        modelKey,
        loadMs: 0,
        threads: activeThreads,
        workerBuild: WORKER_BUILD,
        nestedWorkers: nestedWorkersSpawned,
        heapMiB: heapMiB()
      });
      return;
    }

    post("status", { message: "モデルをメモリへ配置中..." });
    const bytes = new Uint8Array(bytesBuffer);

    try {
      mod.FS_createPath("/", "models", true, true);
    } catch {}
    try {
      mod.FS_unlink("/models/" + fileName);
    } catch {}

    mod.FS_createDataFile("/models", fileName, bytes, true, true);
    bytesBuffer = null;

    let threads = Math.max(1, Math.min(8, nThreads | 0));
    if (threads > 1 && typeof mod.prewarmPthreads === "function") {
      post("status", { message: `WASM スレッド (${threads}) を準備中...` });
      try {
        const ready = await Promise.race([
          mod.prewarmPthreads(threads),
          new Promise((_, rej) => setTimeout(() => rej(new Error("pthread prewarm timeout")), 8000))
        ]);
        if (!ready || ready < threads - 1) {
          threads = Math.max(1, (ready || 0) + 1);
        }
      } catch (e) {
        pushLog("prewarm fallback -> 1 thread: " + (e && e.message ? e.message : String(e)));
        threads = 1;
      }
    } else if (threads > 1) {
      threads = 1;
    }

    post("status", { message: `モデルを初期化中 (${threads}スレッド)...` });
    const t0 = performance.now();
    // Release a previously opened model before opening another one
    if (loadedModelKey && typeof mod.asrClose === "function") {
      try {
        mod.asrClose();
      } catch {}
      loadedModelKey = null;
    }
    // use_gpu:false avoids ggml's CPU-fallback second backend (which spawns 3 more pthreads)
    const ok =
      typeof mod.asrOpenWithOptions === "function"
        ? mod.asrOpenWithOptions("/models/" + fileName, "cohere_v2", { n_threads: threads, use_gpu: false })
        : mod.asrOpen("/models/" + fileName, "cohere_v2", threads);
    const loadMs = Math.round(performance.now() - t0);

    // Weights now live in the WASM heap; free the MEMFS copy of the GGUF (~270 MiB) right away
    try {
      mod.FS_unlink("/models/" + fileName);
    } catch {}

    if (!ok) {
      throw new Error("モデルの読み込みに失敗しました (cohere_v2): " + recentLogs.slice(-3).join(" | "));
    }

    loadedModelKey = modelKey;
    activeThreads = threads;
    post("modelReady", {
      modelKey,
      loadMs,
      threads,
      workerBuild: WORKER_BUILD,
      nestedWorkers: nestedWorkersSpawned,
      heapMiB: heapMiB()
    });
  }

  function normalizeText(segments) {
    if (!Array.isArray(segments) || segments.length === 0) return "";
    return segments
      .map((s) => (s && typeof s.text === "string" ? s.text.trim() : ""))
      .filter(Boolean)
      .join("");
  }

  self.onmessage = async (ev) => {
    const msg = ev.data || {};
    try {
      if (msg.type === "loadModel") {
        await openModel(msg.modelKey, msg.fileName, msg.buffer, msg.threads || 1);
        return;
      }

      if (msg.type === "transcribe") {
        if (!wasmModule || !loadedModelKey) {
          throw new Error("モデルが読み込まれていません");
        }
        const pcm = new Float32Array(msg.pcmBuffer);
        const lang = msg.lang && msg.lang !== "auto" ? msg.lang : "";
        const pcmSamples = pcm.length;
        let sq = 0;
        for (let i = 0; i < pcmSamples; i++) sq += pcm[i] * pcm[i];
        const rms = pcmSamples > 0 ? Math.sqrt(sq / pcmSamples) : 0;
        const nestedBefore = nestedWorkersSpawned;
        post("transcribeStage", {
          reqId: msg.reqId,
          stage: "native_enter",
          pcmSamples,
          rms,
          nestedWorkers: nestedBefore
        });
        const t0 = performance.now();
        const rawSegments = wasmModule.asrTranscribe(pcm, lang);
        const inferenceMs = Math.round(performance.now() - t0);

        const segments = [];
        if (rawSegments && typeof rawSegments.length === "number") {
          for (let i = 0; i < rawSegments.length; i++) {
            const s = rawSegments[i];
            if (!s) continue;
            segments.push({
              text: s.text || "",
              t0: Number(s.t0 || 0),
              t1: Number(s.t1 || 0)
            });
          }
        }
        const text = normalizeText(segments);
        post("transcribeResult", {
          reqId: msg.reqId,
          text,
          segments,
          inferenceMs,
          threads: activeThreads,
          durationMs: Math.round((pcm.length / 16000) * 1000),
          pcmSamples,
          rms,
          nestedWorkers: nestedWorkersSpawned,
          nestedDelta: nestedWorkersSpawned - nestedBefore,
          heapMiB: heapMiB(),
          recentLogs: recentLogs.slice(-6)
        });
        return;
      }

      if (msg.type === "getDiag") {
        post("diag", {
          workerBuild: WORKER_BUILD,
          activeThreads,
          loadedModelKey,
          nestedWorkers: nestedWorkersSpawned,
          heapMiB: heapMiB(),
          recentLogs: recentLogs.slice()
        });
        return;
      }

      if (msg.type === "close") {
        if (wasmModule && wasmModule.asrClose) {
          wasmModule.asrClose();
        }
        loadedModelKey = null;
        post("closed");
      }
    } catch (err) {
      post("error", {
        reqId: msg.reqId || null,
        message: (err && err.message ? err.message : String(err))
      });
    }
  };
}
