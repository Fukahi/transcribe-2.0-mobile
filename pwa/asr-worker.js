// Dedicated Web Worker running CrispASR v0.8.57 WebAssembly (cohere_v2)
// Runs completely off the main thread so waveform/UI stays 60fps smooth.

let wasmModule = null;
let loadedModelKey = null;

function post(type, payload = {}) {
  self.postMessage({ type, ...payload });
}

async function initWasm() {
  if (wasmModule) return wasmModule;
  post("status", { message: "WASM 推論エンジンを初期化中..." });
  importScripts("./wasm/libwhisper.js");
  wasmModule = await whisper_factory({
    locateFile: (file) => "./wasm/" + file,
    print: () => {},
    printErr: (txt) => {
      // Suppress noisy ggml init logs unless error
      if (/error|fail|abort/i.test(String(txt))) {
        console.warn("[WASM]", txt);
      }
    }
  });
  return wasmModule;
}

async function openModel(modelKey, fileName, bytesBuffer, nThreads) {
  const mod = await initWasm();
  if (loadedModelKey === modelKey) {
    post("modelReady", { modelKey });
    return;
  }

  post("status", { message: "モデルをメモリへ読み込み中..." });
  const bytes = new Uint8Array(bytesBuffer);

  try {
    mod.FS_createPath("/", "models", true, true);
  } catch {}
  try {
    mod.FS_unlink("/models/" + fileName);
  } catch {}

  mod.FS_createDataFile("/models", fileName, bytes, true, true);

  let threads = Math.max(1, Math.min(8, nThreads | 0));
  if (threads > 1 && typeof mod.prewarmPthreads === "function") {
    post("status", { message: `WASM スレッド (${threads}) を準備中...` });
    try {
      const ready = await Promise.race([
        mod.prewarmPthreads(threads),
        new Promise((_, rej) => setTimeout(() => rej(new Error("pthread prewarm timeout")), 6000))
      ]);
      if (!ready || ready < threads - 1) {
        threads = Math.max(1, (ready || 0) + 1);
      }
    } catch (e) {
      console.warn("[WASM] prewarmPthreads failed, falling back to 1 thread:", e);
      threads = 1;
    }
  } else if (threads > 1) {
    threads = 1;
  }

  const t0 = performance.now();
  const ok = mod.asrOpen("/models/" + fileName, "cohere_v2", threads);
  const loadMs = Math.round(performance.now() - t0);

  if (!ok) {
    throw new Error("モデルの読み込みに失敗しました (cohere_v2)");
  }

  loadedModelKey = modelKey;
  post("modelReady", { modelKey, loadMs, threads });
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
      await openModel(msg.modelKey, msg.fileName, msg.buffer, msg.threads || 4);
      return;
    }

    if (msg.type === "transcribe") {
      if (!wasmModule || !loadedModelKey) {
        throw new Error("モデルが読み込まれていません");
      }
      const pcm = new Float32Array(msg.pcmBuffer);
      const lang = msg.lang && msg.lang !== "auto" ? msg.lang : "";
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
        durationMs: Math.round((pcm.length / 16000) * 1000)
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
      message: err && err.message ? err.message : String(err)
    });
  }
};
