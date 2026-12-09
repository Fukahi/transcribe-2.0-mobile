// Web Worker running CrispASR (cohere_v2) WebAssembly off the main thread.
// Uses the proxy-to-pthread low-heap build (4-thread pool, 128 MiB initial heap) through the
// async entry points, so this worker never blocks. Rules: pool workers (self.name === "em-pthread")
// only importScripts the loader, and the module is instantiated at top level.

"use strict";

const USE_PTHREAD = typeof SharedArrayBuffer === "function" && self.crossOriginIsolated === true;
const WASM_BASE = new URL(USE_PTHREAD ? "./wasm/" : "./wasm-st/", self.location.href).href;

if (self.name === "em-pthread") {
  // If a browser spawns this script as an Emscripten pthread, delegate to the loader.
  importScripts(new URL("./wasm/libwhisper.js", self.location.href).href);
} else {
  main();
}

function main() {
  const WORKER_BUILD = "v12";
  const MAX_THREADS = 4; // == PTHREAD_POOL_SIZE of the hosted WASM build
  let wasmModule = null;
  let initError = null;
  let loadedModelKey = null;
  let activeThreads = 1;
  let recentLogs = [];
  let nestedWorkersSpawned = 0;
  let stage = "boot";

  // Diagnostics: count nested pthread Workers (installed before the module is instantiated).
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

  function errText(e) {
    return e && e.message ? e.message : String(e);
  }

  // Instantiate at top level: the pthread bootstrap can deadlock inside an active message event.
  const wasmReady = (async () => {
    importScripts(WASM_BASE + "libwhisper.js"); // defines global `whisper_factory`
    const mod = await whisper_factory({
      locateFile: (file) => WASM_BASE + file,
      ENV: { CRISPASR_MEL_SERIAL: "1" },
      print: (txt) => pushLog(txt),
      printErr: (txt) => pushLog(txt)
    });
    wasmModule = mod;
    stage = "module_ready";
    return mod;
  })();
  // Failures are reported to the page when it asks for work; avoid an unhandled rejection here.
  wasmReady.catch((e) => {
    initError = e;
    stage = "init_failed";
    pushLog("init failed: " + errText(e));
  });

  // browserComputeReady() (pthread build only) turns true once the proxied compute thread runs.
  async function waitComputeReady(mod, timeoutMs = 15000) {
    if (typeof mod.browserComputeReady !== "function") return false;
    const t0 = performance.now();
    while (!mod.browserComputeReady()) {
      if (performance.now() - t0 > timeoutMs) {
        throw new Error("WASM の計算スレッドが起動しませんでした (browserComputeReady timeout)");
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    return true;
  }

  // Async WASM entry points deliver ONE value to the callback: the result, or {error: string}.
  function callAsync(fn, ...args) {
    return new Promise((resolve, reject) => {
      try {
        fn(...args, (out) => {
          if (out && typeof out === "object" && !Array.isArray(out) && typeof out.error === "string") {
            reject(new Error(out.error));
          } else {
            resolve(out);
          }
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  async function initWasm() {
    if (initError) throw initError;
    post("status", { key: "worker.initEngine", message: "WASM 推論エンジンを初期化中..." });
    const mod = await wasmReady;
    const hasProxy = await waitComputeReady(mod);
    stage = hasProxy ? "compute_ready" : "single_thread_ready";
    return mod;
  }

  async function openModel(modelKey, fileName, bytesBuffer, nThreads) {
    const mod = await initWasm();
    const hasProxy = typeof mod.asrOpenWithOptionsAsync === "function";
    const threads = hasProxy ? Math.max(1, Math.min(MAX_THREADS, nThreads | 0 || 1)) : 1;

    if (loadedModelKey === modelKey && activeThreads === threads) {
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

    post("status", { key: "worker.placing", message: "モデルをメモリへ配置中...", progress: 72 });
    stage = "fs_write";
    const bytes = new Uint8Array(bytesBuffer);
    try {
      mod.FS_createPath("/", "models", true, true);
    } catch {}
    try {
      mod.FS_unlink("/models/" + fileName);
    } catch {}
    mod.FS_createDataFile("/models", fileName, bytes, true, true, true);
    bytesBuffer = null;

    post("status", { key: "worker.initModel", vars: { threads }, message: `モデルを初期化中 (${threads}スレッド)...`, progress: 82 });
    // Release a previously opened model before opening another one
    if (loadedModelKey && typeof mod.asrClose === "function") {
      try {
        mod.asrClose();
      } catch {}
      loadedModelKey = null;
    }

    stage = "model_open";
    const t0 = performance.now();
    let ok = false;
    try {
      // use_gpu:false avoids ggml's CPU-fallback second backend (which spawns extra pthreads)
      const options = { n_threads: threads, use_gpu: false };
      ok = hasProxy
        ? await callAsync(mod.asrOpenWithOptionsAsync, "/models/" + fileName, "cohere_v2", options)
        : mod.asrOpenWithOptions("/models/" + fileName, "cohere_v2", options);
    } finally {
      // Weights now live in the WASM heap; free the MEMFS copy of the GGUF right away
      try {
        mod.FS_unlink("/models/" + fileName);
      } catch {}
    }
    const loadMs = Math.round(performance.now() - t0);

    if (!ok) {
      throw new Error("モデルの読み込みに失敗しました (cohere_v2): " + recentLogs.slice(-3).join(" | "));
    }

    loadedModelKey = modelKey;
    activeThreads = threads;
    stage = "model_ready";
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
        stage = "native_enter";
        post("transcribeStage", {
          reqId: msg.reqId,
          stage: "native_enter",
          pcmSamples,
          rms,
          nestedWorkers: nestedBefore
        });
        const t0 = performance.now();
        // Async: the work is queued onto the proxied compute pthread; this worker stays responsive.
        const rawSegments =
          typeof wasmModule.asrTranscribeAsync === "function"
            ? await callAsync(wasmModule.asrTranscribeAsync, pcm, lang)
            : wasmModule.asrTranscribe(pcm, lang);
        const inferenceMs = Math.round(performance.now() - t0);
        stage = "model_ready";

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
          stage,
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
      const failedStage = stage;
      const stack = err && err.stack ? String(err.stack).split("\n").slice(0, 3).join(" | ") : "";
      const detail = `[${failedStage}] ${errText(err)}${stack ? " :: " + stack : ""}`;
      pushLog(detail);
      stage = "error";
      post("error", {
        reqId: msg.reqId || null,
        message: detail,
        failedStage,
        heapMiB: heapMiB(),
        recentLogs: recentLogs.slice(-8)
      });
    }
  };
}
