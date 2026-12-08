// オフライン文字起こし PWA (Cohere Transcribe 2.0 Nano + CrispASR WASM)
// 100% client-side, zero backend server, OPFS model cache + SHA-256 verification + IndexedDB recordings.

const APP_BUILD = "v10";
const TARGET_SR = 16000;
const MODEL_REV = "9a191d6b52e9f34aeb69411cb801c0ec4931f857";

const MODELS = {
  Q4_K: {
    key: "Q4_K",
    label: "Q4_K（軽量・スマホ推奨）",
    sizeLabel: "270.5 MB",
    fileName: "cohere-transcribe-2-nano-q4_k.gguf",
    url: `https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/${MODEL_REV}/cohere-transcribe-2-nano-q4_k.gguf`,
    expectedBytes: 283641920,
    expectedSha256: "8371a9b6f043166d2775094de78bf070f949959abb5739be247c5300b8deb3b6"
  },
  Q8_0: {
    key: "Q8_0",
    label: "Q8_0（高精度・PC向け）",
    sizeLabel: "481.1 MB",
    fileName: "cohere-transcribe-2-nano-q8_0.gguf",
    url: `https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/${MODEL_REV}/cohere-transcribe-2-nano-q8_0.gguf`,
    expectedBytes: 504498240,
    expectedSha256: "190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037"
  }
};

const $ = (id) => document.getElementById(id);

const appState = {
  settings: loadSettings(),
  recordings: [],
  cachedModels: new Set(),
  modelReady: false,
  modelBusy: false,
  activeThreads: 0,
  downloading: false,
  worker: null,
  workerReqId: 0,
  pendingRequests: new Map(),
  finalizingTimerId: null,
  finalizingStartMs: 0,
  finalizingAudioSec: "0.0",
  finalizingStageText: "",
  // On-device diagnostics (shown in Settings > 診断ログ)
  diag: {
    appBuild: APP_BUILD,
    workerBuild: "-",
    nestedWorkers: 0,
    heapMiB: 0,
    lastStage: "idle",
    lastPcmSamples: 0,
    lastRms: 0,
    lastInferMs: 0,
    lastError: "",
    recentLogs: []
  },
  // Recording
  recActive: false,
  recPaused: false,
  recView: "wave",
  recStartMs: 0,
  recTitle: "",
  recAmps: [],
  recPcmChunks: [],
  recTotalSamples: 0,
  recTimerId: null,
  audioCtx: null,
  mediaStream: null,
  sourceNode: null,
  procNode: null,
  wakeLock: null,
  // Live pseudo-streaming
  streamBusy: false,
  streamLastSample: 0,
  streamPartial: "",
  // Detail & playback
  detailId: null,
  audioEl: new Audio(),
  playingId: null,
  playPollId: null
};

function loadSettings() {
  const def = {
    modelKey: "Q4_K",
    language: "ja",
    liveStreaming: false,
    threads: 4
  };
  try {
    const saved = JSON.parse(localStorage.getItem("ot_settings") || "{}");
    // Migrate v1-v9 settings: v10 ships the browser-safe proxy-to-pthread WASM (4-thread pool,
    // ~4x faster than 1 thread), so force threads=4 & liveStreaming=false and PERSIST once.
    if (localStorage.getItem("ot_settings_v10") !== "1") {
      const migrated = {
        ...def,
        language: saved.language || "ja",
        modelKey: saved.modelKey || "Q4_K",
        liveStreaming: false,
        threads: 4
      };
      localStorage.setItem("ot_settings", JSON.stringify(migrated));
      localStorage.setItem("ot_settings_v10", "1");
      return migrated;
    }
    // The hosted WASM pool is 4 threads; never exceed it
    return { ...def, ...saved, threads: Math.max(1, Math.min(4, Number(saved.threads) || def.threads)) };
  } catch {
    return def;
  }
}

function saveSettings() {
  localStorage.setItem("ot_settings", JSON.stringify(appState.settings));
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2200);
}

// =========================================================================
// Service Worker & Cross-Origin Isolation Bootstrap (for GitHub Pages WASM)
// =========================================================================
async function bootstrapServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    if (!window.crossOriginIsolated) {
      $("modelCardTitle").textContent = "オフライン環境（WASM）を初期化中...";
      $("downloadModelBtn").disabled = true;
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        // Wait briefly for clients.claim() or reload once so COOP/COEP headers apply
        if (sessionStorage.getItem("coiReloaded") !== "1") {
          sessionStorage.setItem("coiReloaded", "1");
          location.reload();
          return;
        }
      } else if (sessionStorage.getItem("coiReloaded") !== "1") {
        sessionStorage.setItem("coiReloaded", "1");
        location.reload();
        return;
      }
      $("isolationWarn").classList.remove("hidden");
    } else {
      sessionStorage.removeItem("coiReloaded");
      $("isolationWarn").classList.add("hidden");
    }
    return reg;
  } catch (e) {
    console.warn("SW registration failed:", e);
  }
}

// =========================================================================
// OPFS + Cache API Model Storage with Cryptographic SHA-256 Verification
// =========================================================================
async function hasOpfs() {
  return Boolean(navigator.storage && navigator.storage.getDirectory);
}

async function readCachedModel(meta) {
  if (await hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(meta.fileName);
      const file = await fh.getFile();
      if (file.size === meta.expectedBytes) {
        return await file.arrayBuffer();
      }
    } catch {}
  }
  if ("caches" in window) {
    try {
      const cache = await caches.open("offline-transcribe-models-v1");
      const resp = await cache.match(meta.url);
      if (resp) {
        const buf = await resp.arrayBuffer();
        if (buf.byteLength === meta.expectedBytes) return buf;
      }
    } catch {}
  }
  return null;
}

async function hasCachedModel(meta) {
  if (await hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(meta.fileName);
      const file = await fh.getFile();
      if (file.size === meta.expectedBytes) return true;
    } catch {}
  }
  if ("caches" in window) {
    try {
      const cache = await caches.open("offline-transcribe-models-v1");
      const resp = await cache.match(meta.url);
      if (resp) return true;
    } catch {}
  }
  return false;
}

async function saveCachedModel(meta, buffer) {
  if (await hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(meta.fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(buffer);
      await w.close();
      return;
    } catch (e) {
      console.warn("OPFS write fallback to Cache API:", e);
    }
  }
  if ("caches" in window) {
    const cache = await caches.open("offline-transcribe-models-v1");
    await cache.put(
      meta.url,
      new Response(buffer, { headers: { "Content-Type": "application/octet-stream" } })
    );
  }
}

async function deleteCachedModel(meta) {
  if (await hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(meta.fileName);
    } catch {}
  }
  if ("caches" in window) {
    try {
      const cache = await caches.open("offline-transcribe-models-v1");
      await cache.delete(meta.url);
    } catch {}
  }
}

async function sha256Hex(buffer) {
  const hashBuf = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function refreshCachedModelSet() {
  appState.cachedModels.clear();
  for (const meta of Object.values(MODELS)) {
    if (await hasCachedModel(meta)) {
      appState.cachedModels.add(meta.key);
    }
  }
  renderModelCard();
  renderSettingsModels();
}

// =========================================================================
// IndexedDB Local Recordings Store
// =========================================================================
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("offline-transcribe-db", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("recordings")) {
        db.createObjectStore("recordings", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", "readonly");
    const req = tx.objectStore("recordings").getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.createdAtMs - a.createdAtMs));
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(item) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", "readwrite");
    tx.objectStore("recordings").put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", "readwrite");
    tx.objectStore("recordings").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// =========================================================================
// Web Worker Bridge (CrispASR WASM)
// =========================================================================
function fmtErr(e) {
  return e && e.message ? e.message : String(e);
}

function updateDiag(patch = {}) {
  const d = appState.diag;
  if (typeof patch.workerBuild === "string") d.workerBuild = patch.workerBuild;
  if (typeof patch.nestedWorkers === "number") d.nestedWorkers = patch.nestedWorkers;
  if (typeof patch.heapMiB === "number") d.heapMiB = patch.heapMiB;
  if (typeof patch.stage === "string") d.lastStage = patch.stage;
  if (typeof patch.pcmSamples === "number") d.lastPcmSamples = patch.pcmSamples;
  if (typeof patch.rms === "number") d.lastRms = patch.rms;
  if (typeof patch.inferMs === "number") d.lastInferMs = patch.inferMs;
  if (typeof patch.error === "string") d.lastError = patch.error;
  if (Array.isArray(patch.recentLogs)) d.recentLogs = patch.recentLogs.slice(-25).map(String);
  renderDiag();
}

function diagText() {
  const d = appState.diag;
  const lines = [
    `app=${d.appBuild} worker=${d.workerBuild}`,
    `COI=${window.crossOriginIsolated ? "ON" : "OFF"} cores=${navigator.hardwareConcurrency || "?"} mem=${navigator.deviceMemory || "?"}GB`,
    `model=${appState.settings.modelKey} ready=${appState.modelReady} busy=${appState.modelBusy} threads=${appState.activeThreads}/${appState.settings.threads}`,
    `nestedWorkers=${d.nestedWorkers} heapMiB=${d.heapMiB}`,
    `stage=${d.lastStage} pcmSamples=${d.lastPcmSamples} rms=${Number(d.lastRms).toFixed(4)} inferMs=${d.lastInferMs}`,
    `lastError=${d.lastError || "-"}`,
    `ua=${navigator.userAgent}`,
    "--- recent logs ---",
    ...(d.recentLogs.length ? d.recentLogs : ["(none)"])
  ];
  return lines.join("\n");
}

function renderDiag() {
  const el = $("diagLog");
  if (el) el.textContent = diagText();
}

function rejectAllPending(err) {
  const pending = Array.from(appState.pendingRequests.values());
  appState.pendingRequests.clear();
  for (const p of pending) {
    try {
      p.reject(err);
    } catch {}
  }
}

// Tear down the (possibly wedged) worker and reset all model state so the UI can recover.
function resetWorkerState(errMsg) {
  const w = appState.worker;
  appState.worker = null;
  if (w) {
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    try {
      w.terminate();
    } catch {}
  }
  rejectAllPending(new Error(errMsg));
  appState.modelReady = false;
  appState.modelBusy = false;
  appState.activeThreads = 0;
  updateDiag({ error: errMsg });
  syncSettingsUi();
}

function ensureWorker() {
  if (appState.worker) return appState.worker;
  const w = new Worker("./asr-worker.js");
  const handleWorkerFailure = (errMsg) => {
    if (appState.worker !== w) return; // stale worker (already replaced / terminated)
    resetWorkerState(errMsg);
    renderModelCard(errMsg);
    showToast("エラー: " + errMsg);
  };
  w.onmessage = (ev) => {
    if (appState.worker !== w) return;
    const msg = ev.data || {};
    if (msg.type === "status") {
      if (!appState.modelReady) {
        $("modelCardTitle").textContent = "モデルを準備中...";
        $("modelSpinnerLabel").textContent = msg.message;
        $("modelSpinnerRow").classList.remove("hidden");
        $("setupActions").classList.add("hidden");
      }
      return;
    }
    if (msg.type === "modelReady") {
      appState.modelReady = true;
      appState.modelBusy = false;
      appState.activeThreads = msg.threads || appState.settings.threads;
      updateDiag({
        workerBuild: msg.workerBuild,
        nestedWorkers: msg.nestedWorkers,
        heapMiB: msg.heapMiB,
        stage: "model_ready"
      });
      renderModelCard();
      syncSettingsUi();
      showToast(`${msg.modelKey} 準備完了 (${appState.activeThreads}スレッド · ${((msg.loadMs || 0) / 1000).toFixed(1)}s)`);
      return;
    }
    if (msg.type === "transcribeStage") {
      updateDiag({
        stage: msg.stage,
        pcmSamples: msg.pcmSamples,
        rms: msg.rms,
        nestedWorkers: msg.nestedWorkers
      });
      if (msg.stage === "native_enter") {
        appState.finalizingStageText = "ネイティブ推論中";
        renderFinalizingLabel();
      }
      return;
    }
    if (msg.type === "diag") {
      updateDiag({
        workerBuild: msg.workerBuild,
        nestedWorkers: msg.nestedWorkers,
        heapMiB: msg.heapMiB,
        recentLogs: msg.recentLogs
      });
      return;
    }
    if (msg.type === "transcribeResult") {
      updateDiag({
        stage: "done",
        pcmSamples: msg.pcmSamples,
        rms: msg.rms,
        inferMs: msg.inferenceMs,
        nestedWorkers: msg.nestedWorkers,
        heapMiB: msg.heapMiB,
        recentLogs: msg.recentLogs
      });
      const p = appState.pendingRequests.get(msg.reqId);
      if (p) {
        appState.pendingRequests.delete(msg.reqId);
        p.resolve(msg);
      }
      return;
    }
    if (msg.type === "error") {
      updateDiag({ stage: "error", error: msg.message });
      if (msg.reqId && appState.pendingRequests.has(msg.reqId)) {
        const p = appState.pendingRequests.get(msg.reqId);
        appState.pendingRequests.delete(msg.reqId);
        p.reject(new Error(msg.message));
      } else {
        appState.modelBusy = false;
        renderModelCard(msg.message);
        showToast("エラー: " + msg.message);
      }
    }
  };
  w.onerror = (e) => {
    handleWorkerFailure("WASM Worker エラー: " + ((e && e.message) || "読み込み失敗"));
  };
  w.onmessageerror = () => {
    handleWorkerFailure("WASM Worker エラー: メッセージのデシリアライズに失敗しました");
  };
  appState.worker = w;
  return w;
}

function workerTranscribe(pcmFloat32, lang, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const w = ensureWorker();
    const reqId = ++appState.workerReqId;
    const timer = setTimeout(() => {
      if (!appState.pendingRequests.has(reqId)) return;
      const msg = `文字起こしが ${Math.round(timeoutMs / 1000)} 秒以内に完了しませんでした（WASM ワーカーを再起動しました）`;
      resetWorkerState(msg);
      updateDiag({ stage: "timeout" });
      renderModelCard();
      // Reload the model in a fresh worker so the app is usable again
      if (appState.cachedModels.has(appState.settings.modelKey)) {
        downloadAndLoadModel(appState.settings.modelKey);
      }
    }, timeoutMs);
    appState.pendingRequests.set(reqId, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      }
    });
    const copy = new Float32Array(pcmFloat32);
    try {
      w.postMessage({ type: "transcribe", reqId, pcmBuffer: copy.buffer, lang }, [copy.buffer]);
    } catch (e) {
      appState.pendingRequests.delete(reqId);
      clearTimeout(timer);
      reject(e);
    }
  });
}

async function downloadAndLoadModel(modelKey = appState.settings.modelKey) {
  if (appState.downloading || appState.modelBusy) return;
  if (!window.crossOriginIsolated) {
    $("isolationWarn").classList.remove("hidden");
    showToast("マルチスレッド WASM が未有効です。再読み込みをお試しください");
    return;
  }

  const meta = MODELS[modelKey];
  if (!meta) return;

  appState.downloading = true;
  appState.modelReady = false;
  $("modelCard").classList.remove("hidden");
  $("modelErrorText").classList.add("hidden");
  $("setupActions").classList.add("hidden");
  $("modelSpinnerRow").classList.remove("hidden");
  $("modelCardTitle").textContent = "モデルを準備中...";
  $("modelSpinnerLabel").textContent = "保存済みモデルを確認中...";

  try {
    let buffer = await readCachedModel(meta);
    if (buffer) {
      $("modelSpinnerLabel").textContent = "SHA-256 整合性を検証中...";
      const hash = await sha256Hex(buffer);
      if (hash !== meta.expectedSha256) {
        await deleteCachedModel(meta);
        buffer = null;
      }
    }

    if (!buffer) {
      $("modelCardTitle").textContent = "モデルをダウンロード中...";
      $("modelSpinnerLabel").textContent = `${meta.label} を取得中...`;
      $("modelProgressWrap").classList.remove("hidden");
      $("modelProgressBar").style.width = "0%";
      $("modelProgressText").textContent = `0.0 / ${(meta.expectedBytes / 1048576).toFixed(1)} MB`;

      const resp = await fetch(meta.url, { mode: "cors", credentials: "omit" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} でモデル取得に失敗`);

      const out = new Uint8Array(meta.expectedBytes);
      const reader = resp.body.getReader();
      let offset = 0;
      let lastUi = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > meta.expectedBytes) {
          throw new Error("モデルサイズが上限を超過しました");
        }
        out.set(value, offset);
        offset += value.byteLength;
        const now = performance.now();
        if (now - lastUi >= 120 || offset === meta.expectedBytes) {
          lastUi = now;
          const pct = (offset / meta.expectedBytes) * 100;
          $("modelProgressBar").style.width = `${pct.toFixed(1)}%`;
          $("modelProgressText").textContent =
            `${(offset / 1048576).toFixed(1)} / ${(meta.expectedBytes / 1048576).toFixed(1)} MB`;
        }
      }

      if (offset !== meta.expectedBytes) {
        throw new Error(`ダウンロード不完全 (${offset} / ${meta.expectedBytes} bytes)`);
      }

      $("modelSpinnerLabel").textContent = "SHA-256 整合性を検証中...";
      const hash = await sha256Hex(out.buffer);
      if (hash !== meta.expectedSha256) {
        throw new Error("モデルの SHA-256 検証に失敗しました");
      }

      $("modelSpinnerLabel").textContent = "ブラウザ内オフライン領域へ保存中...";
      await saveCachedModel(meta, out.buffer);
      buffer = out.buffer;
      await refreshCachedModelSet();
    }

    appState.downloading = false;
    appState.modelBusy = true;
    $("modelProgressWrap").classList.add("hidden");
    $("modelCardTitle").textContent = "WASM エンジンを起動中...";
    $("modelSpinnerLabel").textContent = "モデルを展開しています（数秒かかります）";

    const w = ensureWorker();
    w.postMessage(
      {
        type: "loadModel",
        modelKey: meta.key,
        fileName: meta.fileName,
        buffer,
        threads: appState.settings.threads
      },
      [buffer]
    );
  } catch (err) {
    appState.downloading = false;
    appState.modelBusy = false;
    renderModelCard(err.message || "モデル準備に失敗しました");
  }
}

// =========================================================================
// Audio Utilities (Downsample 16kHz, WAV Encode, Speech Activity Timeline)
// =========================================================================
function downsampleTo16k(float32, inputRate) {
  if (inputRate === TARGET_SR) return new Float32Array(float32);
  const ratio = inputRate / TARGET_SR;
  const outLen = Math.floor(float32.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const v0 = float32[idx] || 0;
    const v1 = float32[Math.min(idx + 1, float32.length - 1)] || 0;
    out[i] = v0 * (1 - frac) + v1 * frac;
  }
  return out;
}

function concatFloat32(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function encodeWavBlob(pcmFloat32) {
  const n = pcmFloat32.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + n * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, TARGET_SR, true);
  dv.setUint32(28, TARGET_SR * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, "data");
  dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, pcmFloat32[i]));
    dv.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

function computeSpeechSpans(pcmFloat32) {
  const win = 1600; // 100ms
  const n = pcmFloat32.length;
  if (n < win) return [];
  const spans = [];
  let inSpeech = false;
  let start = 0;
  for (let i = 0; i < n; i += win) {
    const end = Math.min(n, i + win);
    let sq = 0;
    for (let j = i; j < end; j++) sq += pcmFloat32[j] * pcmFloat32[j];
    const rms = Math.sqrt(sq / (end - i));
    const speech = rms >= 0.014;
    if (speech && !inSpeech) {
      inSpeech = true;
      start = i / n;
    } else if (!speech && inSpeech) {
      inSpeech = false;
      spans.push([start, i / n]);
    }
  }
  if (inSpeech) spans.push([start, 1]);
  return spans;
}

// =========================================================================
// Formatting Helpers
// =========================================================================
function formatDefaultTitle(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 (${hh}:${mm})`;
}

function formatDateSub(ms) {
  const d = new Date(ms);
  const w = ["日", "月", "火", "水", "木", "金", "土"][d.getDay()];
  return `${d.getMonth() + 1}月${d.getDate()}日(${w})`;
}

function formatMonth(ms) {
  return `${new Date(ms).getMonth() + 1}月`;
}

function formatMmSs(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

function formatRecTimer(ms) {
  const c = Math.max(0, ms);
  const sec = Math.floor(c / 1000);
  const t = Math.floor((c % 1000) / 100);
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}.${t}`;
}

function toSrt(item) {
  const fmt = (ms) => {
    const c = Math.max(0, Math.round(ms));
    const h = Math.floor(c / 3600000);
    const m = Math.floor((c % 3600000) / 60000);
    const s = Math.floor((c % 60000) / 1000);
    const r = c % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
  };
  if (item.segments && item.segments.length > 0) {
    return item.segments
      .map((seg, i) => `${i + 1}\n${fmt((seg.t0 || 0) * 10)} --> ${fmt(Math.max((seg.t1 || 0) * 10, (seg.t0 || 0) * 10 + 500))}\n${(seg.text || "").trim()}`)
      .join("\n\n");
  }
  return item.transcript ? `1\n00:00:00,000 --> ${fmt(item.durationMs || 1000)}\n${item.transcript}\n` : "";
}

// =========================================================================
// Drawing: Speech Timeline Bar & Scrolling Dot Waveform
// =========================================================================
function drawSpeechBar(canvas, spans, progress = 0) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 280;
  const h = canvas.clientHeight || 5;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const r = h / 2;
  const pill = (x, width, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, 0, Math.max(h, width), h, r);
    ctx.fill();
  };

  pill(0, w, "#4a525a");
  for (const [s, e] of spans || []) {
    const sx = Math.max(0, Math.min(w, s * w));
    const ex = Math.max(sx + h, Math.min(w, e * w));
    pill(sx, ex - sx, "#c5d6f6");
  }
  if (progress > 0) {
    pill(0, Math.min(w, progress * w), "#ed5c52");
  }
}

function drawWaveform() {
  const canvas = $("waveCanvas");
  if (!canvas || canvas.clientWidth === 0) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const barW = 5;
  const gap = 7;
  const step = barW + gap;
  const centerY = h * 0.56;
  const maxBarH = h * 0.44;
  const minDotH = barW;

  const maxSlots = Math.max(1, Math.floor((w - 24) / step));
  const vis = appState.recAmps.slice(-maxSlots);
  const rightEdge = w - 12;

  ctx.fillStyle = "rgba(197, 214, 246, 0.85)";
  for (let i = 0; i < vis.length; i++) {
    const fromRight = vis.length - 1 - i;
    const x = rightEdge - fromRight * step - barW;
    if (x < 0) continue;
    const amp = Math.max(0, Math.min(1, vis[i]));
    const bh = Math.max(minDotH, minDotH + amp * (maxBarH - minDotH));
    ctx.beginPath();
    ctx.roundRect(x, centerY - bh / 2, barW, bh, barW / 2);
    ctx.fill();
  }
}

// =========================================================================
// Rendering Views
// =========================================================================
function switchView(name) {
  for (const id of ["viewHome", "viewRecording", "viewDetail"]) {
    $(id).classList.toggle("active", id === name);
  }
}

function renderModelCard(errMsg = null) {
  const meta = MODELS[appState.settings.modelKey];
  const card = $("modelCard");
  if (appState.modelReady) {
    card.classList.add("hidden");
    $("recordFab").disabled = false;
    return;
  }
  card.classList.remove("hidden");
  $("recordFab").disabled = true;

  const isCached = appState.cachedModels.has(meta.key);
  if (!appState.downloading && !appState.modelBusy) {
    $("modelSpinnerRow").classList.add("hidden");
    $("setupActions").classList.remove("hidden");
    $("modelCardTitle").textContent = isCached
      ? "オフラインモデルを読み込む"
      : "オフライン音声モデルを準備";
    $("modelCardDesc").textContent = isCached
      ? `保存済みの ${meta.label} (${meta.sizeLabel}) をブラウザ内 WASM へ読み込みます。`
      : `Cohere Transcribe 2.0 Nano (${meta.sizeLabel}) をブラウザ内に 1 回だけ保存すると、以降ずっとオフラインで文字起こしできます。`;
    $("downloadModelBtn").textContent = isCached
      ? `モデルを読み込む (${meta.key})`
      : `ダウンロード (${meta.sizeLabel})`;
    $("downloadModelBtn").disabled = false;
    $("modelProgressWrap").classList.add("hidden");
  } else {
    $("setupActions").classList.add("hidden");
    $("modelSpinnerRow").classList.remove("hidden");
  }

  if (errMsg) {
    $("modelErrorText").textContent = errMsg;
    $("modelErrorText").classList.remove("hidden");
  } else {
    $("modelErrorText").classList.add("hidden");
  }
}

function renderRecordingsList() {
  const q = $("searchInput").value.trim().toLowerCase();
  const list = appState.recordings.filter(
    (r) => !q || r.title.toLowerCase().includes(q) || (r.transcript || "").toLowerCase().includes(q)
  );
  const container = $("recordingsList");
  container.innerHTML = "";
  $("emptyState").classList.toggle("hidden", list.length > 0 || !appState.modelReady);

  let lastMonth = null;
  for (const item of list) {
    const m = formatMonth(item.createdAtMs);
    if (m !== lastMonth) {
      lastMonth = m;
      const hdr = document.createElement("div");
      hdr.className = "month-header";
      hdr.textContent = m;
      container.appendChild(hdr);
    }

    const card = document.createElement("div");
    card.className = "rec-card";
    const isPlaying = appState.playingId === item.id && !appState.audioEl.paused;
    card.innerHTML = `
      <div class="rec-card-top">
        <div class="rec-card-title">${escapeHtml(item.title)}</div>
        <button class="icon-btn rec-card-play" aria-label="再生">
          <svg class="ic" viewBox="0 0 24 24">${
            isPlaying
              ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
              : '<path d="M8 5v14l11-7z"/>'
          }</svg>
        </button>
      </div>
      <div class="rec-card-meta">
        <span>${formatDateSub(item.createdAtMs)}</span>
        <span>${formatMmSs(item.durationMs)}</span>
      </div>
      ${
        item.status === "transcribing"
          ? '<div class="rec-card-preview">文字起こし中...</div>'
          : item.status === "error"
            ? '<div class="rec-card-preview">⚠ 文字起こしに失敗しました（開いて「再変換」で再試行）</div>'
            : item.transcript
              ? `<div class="rec-card-preview">${escapeHtml(item.transcript)}</div>`
              : ""
      }
      <canvas class="speech-bar-canvas"></canvas>
    `;

    card.querySelector(".rec-card-play").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePlayback(item);
    });
    card.addEventListener("click", () => openDetail(item.id));
    container.appendChild(card);

    const canvas = card.querySelector("canvas");
    const prog =
      appState.playingId === item.id && appState.audioEl.duration > 0
        ? appState.audioEl.currentTime / appState.audioEl.duration
        : 0;
    requestAnimationFrame(() => drawSpeechBar(canvas, item.vadSpans, prog));
  }
}

function renderSettingsModels() {
  const wrap = $("modelOptions");
  wrap.innerHTML = "";
  for (const meta of Object.values(MODELS)) {
    const selected = appState.settings.modelKey === meta.key;
    const cached = appState.cachedModels.has(meta.key);
    const el = document.createElement("div");
    el.className = "model-opt" + (selected ? " selected" : "");
    el.innerHTML = `
      <div>
        <div class="model-opt-name">${meta.label}</div>
        <div class="model-opt-sub">${meta.sizeLabel} · ${cached ? "保存済み" : "未取得"}</div>
      </div>
      <div class="model-opt-actions">
        ${cached ? '<button class="icon-btn del-model" title="削除"><svg class="ic" viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5-1-1h-5l-1 1H5v2h14V4h-3.5z"/></svg></button>' : ""}
      </div>
    `;
    el.addEventListener("click", () => {
      $("settingsBackdrop").classList.add("hidden");
      if (appState.settings.modelKey !== meta.key) {
        appState.settings.modelKey = meta.key;
        saveSettings();
        appState.modelReady = false;
        renderSettingsModels();
        downloadAndLoadModel(meta.key);
      } else if (!appState.modelReady) {
        downloadAndLoadModel(meta.key);
      }
    });
    const delBtn = el.querySelector(".del-model");
    if (delBtn) {
      delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await deleteCachedModel(meta);
        if (appState.settings.modelKey === meta.key) appState.modelReady = false;
        await refreshCachedModelSet();
        showToast(`${meta.key} を削除しました`);
      });
    }
    wrap.appendChild(el);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// =========================================================================
// Recording & Live Pseudo-Streaming
// =========================================================================
async function startRecording() {
  if (!appState.modelReady) {
    showToast("先にモデルを読み込んでください");
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast("このブラウザではマイク入力が利用できません");
    return;
  }

  stopPlayback();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);

    appState.mediaStream = stream;
    appState.audioCtx = ctx;
    appState.sourceNode = src;
    appState.procNode = proc;
    appState.recActive = true;
    appState.recPaused = false;
    appState.recStartMs = Date.now();
    appState.recTitle = formatDefaultTitle(appState.recStartMs);
    appState.recAmps = [];
    appState.recPcmChunks = [];
    appState.recTotalSamples = 0;
    appState.streamBusy = false;
    appState.streamLastSample = 0;
    appState.streamPartial = "";

    if ("wakeLock" in navigator) {
      navigator.wakeLock.request("screen").then((wl) => (appState.wakeLock = wl)).catch(() => {});
    }

    $("recTitle").textContent = appState.recTitle;
    $("recTimer").textContent = "00:00.0";
    $("recDot").classList.remove("paused");
    $("pauseLabel").textContent = "一時停止";
    $("finalizingOverlay").classList.add("hidden");
    $("liveTranscriptText").innerHTML = '<span class="muted">話しかけるとリアルタイムで文字起こしが表示されます...</span>';
    setRecView("wave");
    switchView("viewRecording");

    proc.onaudioprocess = (ev) => {
      if (!appState.recActive || appState.recPaused) return;
      const input = ev.inputBuffer.getChannelData(0);
      let sq = 0;
      for (let i = 0; i < input.length; i++) sq += input[i] * input[i];
      const rms = Math.sqrt(sq / input.length);
      const amp = Math.min(1, rms * 5.2);
      appState.recAmps.push(amp);
      if (appState.recAmps.length > 90) appState.recAmps.shift();
      if (appState.recView === "wave") drawWaveform();

      const speaking = rms >= 0.015;
      const vadEl = $("liveVadStatus");
      vadEl.textContent = speaking ? "発話を検出中" : "音声待機中";
      vadEl.classList.toggle("speaking", speaking);

      const pcm16k = downsampleTo16k(input, ctx.sampleRate);
      appState.recPcmChunks.push(pcm16k);
      appState.recTotalSamples += pcm16k.length;

      // Pseudo-streaming refresh every ~2.5s of newly captured audio when worker is idle
      if (
        appState.settings.liveStreaming &&
        !appState.streamBusy &&
        appState.recTotalSamples - appState.streamLastSample >= TARGET_SR * 2.5
      ) {
        appState.streamBusy = true;
        appState.streamLastSample = appState.recTotalSamples;
        const snapshot = concatFloat32(appState.recPcmChunks);
        // Keep partial window capped to last 15s for snappy live updates
        const win = snapshot.length > TARGET_SR * 15 ? snapshot.slice(-TARGET_SR * 15) : snapshot;
        workerTranscribe(win, appState.settings.language)
          .then((res) => {
            if (!appState.recActive) return;
            if (res.text) {
              appState.streamPartial = res.text;
              $("liveTranscriptText").innerHTML = `<span class="partial">${escapeHtml(res.text)}</span>`;
            }
          })
          .catch(() => {})
          .finally(() => {
            appState.streamBusy = false;
          });
      }
    };

    src.connect(proc);
    proc.connect(ctx.destination);

    appState.recTimerId = setInterval(() => {
      const durMs = (appState.recTotalSamples / TARGET_SR) * 1000;
      $("recTimer").textContent = formatRecTimer(durMs);
    }, 80);
  } catch (e) {
    showToast("マイク許可を確認してください: " + e.message);
  }
}

function setRecView(mode) {
  appState.recView = mode;
  $("toggleWaveBtn").classList.toggle("active", mode === "wave");
  $("toggleTextBtn").classList.toggle("active", mode === "text");
  $("waveCanvas").classList.toggle("hidden", mode !== "wave");
  $("liveTranscriptPane").classList.toggle("hidden", mode !== "text");
  if (mode === "wave") requestAnimationFrame(drawWaveform);
}

async function cleanupAudioCapture() {
  appState.recActive = false;
  clearInterval(appState.recTimerId);
  try { appState.procNode?.disconnect(); } catch {}
  try { appState.sourceNode?.disconnect(); } catch {}
  try { appState.mediaStream?.getTracks().forEach((t) => t.stop()); } catch {}
  try { await appState.audioCtx?.close(); } catch {}
  try { await appState.wakeLock?.release(); } catch {}
  appState.wakeLock = null;
}

async function discardRecording() {
  await cleanupAudioCapture();
  appState.recPcmChunks = [];
  switchView("viewHome");
}

function renderFinalizingLabel() {
  const sec = ((performance.now() - appState.finalizingStartMs) / 1000).toFixed(1);
  const th = appState.activeThreads || appState.settings.threads;
  const stage = appState.finalizingStageText ? ` · ${appState.finalizingStageText}` : "";
  $("finalizingLabel").textContent =
    `WASM 文字起こし中 (${th}スレッド · 音声${appState.finalizingAudioSec}s · ${sec}s${stage})`;
}

async function refreshRecordings() {
  appState.recordings = await dbGetAll();
  renderRecordingsList();
}

async function stopAndSaveRecording() {
  if (!appState.recActive) return;
  await cleanupAudioCapture();

  const pcm = concatFloat32(appState.recPcmChunks);
  appState.recPcmChunks = [];
  if (pcm.length < TARGET_SR * 0.25) {
    showToast("録音が短すぎるため破棄しました");
    switchView("viewHome");
    return;
  }

  // 1) Persist the recording BEFORE inference so audio is never lost (crash / timeout / cancel)
  const item = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    title: appState.recTitle,
    createdAtMs: appState.recStartMs,
    durationMs: Math.round((pcm.length / TARGET_SR) * 1000),
    wavBlob: encodeWavBlob(pcm),
    transcript: "",
    segments: [],
    vadSpans: computeSpeechSpans(pcm),
    modelKey: appState.settings.modelKey,
    inferenceMs: 0,
    status: "transcribing"
  };
  try {
    await dbPut(item);
    await refreshRecordings();
  } catch (e) {
    showToast("録音の保存に失敗しました: " + fmtErr(e));
  }

  appState.finalizingStartMs = performance.now();
  appState.finalizingAudioSec = (pcm.length / TARGET_SR).toFixed(1);
  appState.finalizingStageText = "";
  renderFinalizingLabel();
  clearInterval(appState.finalizingTimerId);
  appState.finalizingTimerId = setInterval(renderFinalizingLabel, 200);
  $("finalizingOverlay").classList.remove("hidden");
  $("pauseBtn").disabled = true;
  $("stopBtn").disabled = true;

  try {
    const audioSec = pcm.length / TARGET_SR;
    const timeoutMs = Math.max(90000, Math.round(30000 + audioSec * 4000));
    const res = await workerTranscribe(pcm, appState.settings.language, timeoutMs);
    // 2) Update the same item with the transcript
    item.transcript = res.text || appState.streamPartial || "";
    item.segments = res.segments || [];
    item.inferenceMs = res.inferenceMs || 0;
    item.status = "done";
    delete item.errorMessage;
    await dbPut(item);
    await refreshRecordings();
    openDetail(item.id);
  } catch (err) {
    // 3) Keep the WAV; mark as error so the user can retry with 再変換
    const message = fmtErr(err);
    item.status = "error";
    item.errorMessage = message;
    try {
      await dbPut(item);
      await refreshRecordings();
    } catch {}
    showToast("文字起こしエラー: " + message + "（録音は保存済み・再変換で再試行できます）");
    switchView("viewHome");
  } finally {
    clearInterval(appState.finalizingTimerId);
    $("finalizingOverlay").classList.add("hidden");
    $("pauseBtn").disabled = false;
    $("stopBtn").disabled = false;
  }
}

async function importAudioFile(file) {
  if (!file) return;
  if (!appState.modelReady) {
    showToast("先にモデルを読み込んでください");
    return;
  }
  showToast("音声をデコード・文字起こし中...");
  try {
    const arr = await file.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    const len = decoded.length;
    const mono = new Float32Array(len);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const ch = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += ch[i] / decoded.numberOfChannels;
    }
    const pcm = downsampleTo16k(mono, decoded.sampleRate);
    await ctx.close();

    const res = await workerTranscribe(pcm, appState.settings.language);
    const item = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      title: file.name.replace(/\.[^.]+$/, "") || formatDefaultTitle(Date.now()),
      createdAtMs: Date.now(),
      durationMs: Math.round((pcm.length / TARGET_SR) * 1000),
      wavBlob: encodeWavBlob(pcm),
      transcript: res.text || "",
      segments: res.segments || [],
      vadSpans: computeSpeechSpans(pcm),
      modelKey: appState.settings.modelKey,
      inferenceMs: res.inferenceMs || 0
    };
    await dbPut(item);
    appState.recordings = await dbGetAll();
    renderRecordingsList();
    openDetail(item.id);
  } catch (e) {
    showToast("ファイル読込エラー: " + e.message);
  }
}

// =========================================================================
// Detail & Audio Playback
// =========================================================================
function openDetail(id) {
  const item = appState.recordings.find((r) => r.id === id);
  if (!item) return;
  appState.detailId = id;
  $("detailTitle").textContent = item.title;
  $("detailTranscript").textContent =
    item.transcript ||
    (item.status === "transcribing"
      ? "文字起こし中..."
      : item.status === "error"
        ? `文字起こしに失敗しました: ${item.errorMessage || "不明なエラー"}\n録音は保存されています。「再変換」で再試行できます。`
        : "音声が検出されませんでした");
  $("detailDurTime").textContent = formatMmSs(item.durationMs);
  $("detailCurTime").textContent = "00:00";
  $("detailSeek").value = 0;

  if (item.inferenceMs > 0 && item.durationMs > 0) {
    const rtf = item.inferenceMs / item.durationMs;
    $("detailSpeedMeta").textContent =
      `${item.modelKey || "Q4_K"} · ${(item.inferenceMs / 1000).toFixed(2)}s (${(1 / Math.max(rtf, 0.01)).toFixed(1)}x)`;
  } else {
    $("detailSpeedMeta").textContent = item.modelKey || "Q4_K";
  }

  switchView("viewDetail");
  requestAnimationFrame(() => drawSpeechBar($("detailSpeechBar"), item.vadSpans, 0));
  updateDetailPlayIcon();
}

function togglePlayback(item) {
  if (appState.playingId === item.id) {
    if (appState.audioEl.paused) {
      appState.audioEl.play();
      startPlayPoll();
    } else {
      appState.audioEl.pause();
    }
    updateDetailPlayIcon();
    renderRecordingsList();
    return;
  }

  stopPlayback();
  const url = URL.createObjectURL(item.wavBlob);
  appState.audioEl._objUrl = url;
  appState.audioEl.src = url;
  appState.playingId = item.id;
  appState.audioEl.play();
  startPlayPoll();
  updateDetailPlayIcon();
  renderRecordingsList();
}

function stopPlayback() {
  clearInterval(appState.playPollId);
  appState.audioEl.pause();
  if (appState.audioEl._objUrl) {
    URL.revokeObjectURL(appState.audioEl._objUrl);
    appState.audioEl._objUrl = null;
  }
  appState.playingId = null;
  updateDetailPlayIcon();
}

function startPlayPoll() {
  clearInterval(appState.playPollId);
  appState.playPollId = setInterval(() => {
    const dur = appState.audioEl.duration || 0;
    const cur = appState.audioEl.currentTime || 0;
    const prog = dur > 0 ? Math.min(1, cur / dur) : 0;
    if (appState.detailId && appState.playingId === appState.detailId) {
      $("detailCurTime").textContent = formatMmSs(cur * 1000);
      $("detailSeek").value = Math.round(prog * 1000);
      const item = appState.recordings.find((r) => r.id === appState.detailId);
      if (item) drawSpeechBar($("detailSpeechBar"), item.vadSpans, prog);
    }
  }, 80);
}

function updateDetailPlayIcon() {
  const playing = appState.detailId && appState.playingId === appState.detailId && !appState.audioEl.paused;
  $("detailPlayIcon").innerHTML = playing
    ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
    : '<path d="M8 5v14l11-7z"/>';
}

appState.audioEl.addEventListener("ended", () => {
  clearInterval(appState.playPollId);
  updateDetailPlayIcon();
  renderRecordingsList();
});

async function copyText(text) {
  if (!text) {
    showToast("コピーするテキストがありません");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast("クリップボードにコピーしました");
  } catch {
    showToast("コピーに失敗しました");
  }
}

// =========================================================================
// Event Bindings & Boot
// =========================================================================
function syncSettingsUi() {
  document.querySelectorAll("#langChips .filter-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.lang === appState.settings.language);
  });
  document.querySelectorAll("#threadChips .filter-chip").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.threads) === appState.settings.threads);
  });
  $("liveToggle").checked = appState.settings.liveStreaming;
  const diag = $("diagFooter");
  if (diag) {
    const coi = window.crossOriginIsolated ? "ON" : "OFF";
    const th = appState.activeThreads ? `${appState.activeThreads}スレッド稼働中` : "未読込";
    diag.textContent = `オフライン文字起こし PWA (${APP_BUILD}) · COI:${coi} · WASM:${th} · Cohere Transcribe 2.0 Nano`;
  }
  renderDiag();
}

$("cancelInferBtn").addEventListener("click", () => {
  clearInterval(appState.finalizingTimerId);
  resetWorkerState("キャンセルしました");
  updateDiag({ stage: "cancelled" });
  $("finalizingOverlay").classList.add("hidden");
  $("pauseBtn").disabled = false;
  $("stopBtn").disabled = false;
  switchView("viewHome");
  renderModelCard();
  if (appState.cachedModels.has(appState.settings.modelKey)) {
    downloadAndLoadModel(appState.settings.modelKey);
  }
});

$("searchInput").addEventListener("input", renderRecordingsList);
$("importBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (e) => {
  const f = e.target.files?.[0];
  if (f) importAudioFile(f);
  e.target.value = "";
});

$("downloadModelBtn").addEventListener("click", () => downloadAndLoadModel());
$("recordFab").addEventListener("click", startRecording);
$("toggleWaveBtn").addEventListener("click", () => setRecView("wave"));
$("toggleTextBtn").addEventListener("click", () => setRecView("text"));
$("recDiscardBtn").addEventListener("click", discardRecording);
$("stopBtn").addEventListener("click", stopAndSaveRecording);

$("pauseBtn").addEventListener("click", () => {
  appState.recPaused = !appState.recPaused;
  $("recDot").classList.toggle("paused", appState.recPaused);
  $("pauseLabel").textContent = appState.recPaused ? "再開" : "一時停止";
  $("pauseIcon").innerHTML = appState.recPaused
    ? '<path d="M8 5v14l11-7z"/>'
    : '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
});

$("detailBackBtn").addEventListener("click", () => {
  switchView("viewHome");
  renderRecordingsList();
});

$("detailPlayBtn").addEventListener("click", () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (item) togglePlayback(item);
});

$("detailSeek").addEventListener("input", (e) => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item) return;
  if (appState.playingId !== item.id) togglePlayback(item);
  const frac = Number(e.target.value) / 1000;
  if (appState.audioEl.duration > 0) {
    appState.audioEl.currentTime = frac * appState.audioEl.duration;
  }
});

$("detailCopyBtn").addEventListener("click", () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (item) copyText(item.transcript);
});

$("detailSrtBtn").addEventListener("click", () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (item) copyText(toSrt(item));
});

$("detailShareBtn").addEventListener("click", async () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item) return;
  if (navigator.share) {
    try {
      await navigator.share({ text: item.transcript });
    } catch {}
  } else {
    copyText(item.transcript);
  }
});

$("detailRenameBtn").addEventListener("click", async () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item) return;
  const next = prompt("タイトルを編集", item.title);
  if (next && next.trim()) {
    item.title = next.trim();
    await dbPut(item);
    appState.recordings = await dbGetAll();
    $("detailTitle").textContent = item.title;
    renderRecordingsList();
  }
});

$("detailRetranscribeBtn").addEventListener("click", async () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item || !appState.modelReady) return;
  showToast("再文字起こし中...");
  try {
    const arr = await item.wavBlob.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const dec = await ctx.decodeAudioData(arr.slice(0));
    const pcm = downsampleTo16k(dec.getChannelData(0), dec.sampleRate);
    await ctx.close();
    const res = await workerTranscribe(pcm, appState.settings.language);
    item.transcript = res.text || "";
    item.segments = res.segments || [];
    item.inferenceMs = res.inferenceMs || 0;
    item.modelKey = appState.settings.modelKey;
    item.status = "done";
    delete item.errorMessage;
    await dbPut(item);
    appState.recordings = await dbGetAll();
    openDetail(item.id);
    showToast(`再変換完了 (${(item.inferenceMs / 1000).toFixed(2)}s)`);
  } catch (e) {
    item.status = "error";
    item.errorMessage = fmtErr(e);
    try {
      await dbPut(item);
      appState.recordings = await dbGetAll();
      renderRecordingsList();
      if (appState.detailId === item.id) openDetail(item.id);
    } catch {}
    showToast("再変換失敗: " + fmtErr(e));
  }
});

$("detailDeleteBtn").addEventListener("click", async () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item) return;
  if (!confirm("この録音を完全に削除しますか？")) return;
  if (appState.playingId === item.id) stopPlayback();
  await dbDelete(item.id);
  appState.recordings = await dbGetAll();
  switchView("viewHome");
  renderRecordingsList();
});

$("copyDiagBtn").addEventListener("click", () => copyText(diagText()));

$("settingsBtn").addEventListener("click", () => {
  if (appState.worker) {
    try {
      appState.worker.postMessage({ type: "getDiag" });
    } catch {}
  }
  syncSettingsUi();
  renderSettingsModels();
  $("settingsBackdrop").classList.remove("hidden");
});

$("settingsBackdrop").addEventListener("click", (e) => {
  if (e.target === $("settingsBackdrop")) {
    $("settingsBackdrop").classList.add("hidden");
  }
});

document.querySelectorAll("#langChips .filter-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    appState.settings.language = btn.dataset.lang;
    saveSettings();
    syncSettingsUi();
  });
});

document.querySelectorAll("#threadChips .filter-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    appState.settings.threads = Number(btn.dataset.threads);
    saveSettings();
    syncSettingsUi();
    if (appState.modelReady) {
      appState.modelReady = false;
      downloadAndLoadModel(appState.settings.modelKey);
    }
  });
});

$("liveToggle").addEventListener("change", (e) => {
  appState.settings.liveStreaming = e.target.checked;
  saveSettings();
});

(async function boot() {
  // Show setup card immediately on first paint (never block UI behind SW install)
  syncSettingsUi();
  renderModelCard();

  appState.recordings = await dbGetAll().catch(() => []);
  // A previous session may have died mid-inference: surface those recordings as retryable
  for (const r of appState.recordings) {
    if (r.status === "transcribing") {
      r.status = "error";
      r.errorMessage = "前回の文字起こしが中断されました";
      await dbPut(r).catch(() => {});
    }
  }
  await refreshCachedModelSet();
  renderRecordingsList();

  await bootstrapServiceWorker();
  renderModelCard();

  // Auto-load model if already cached offline and isolated
  if (window.crossOriginIsolated && appState.cachedModels.has(appState.settings.modelKey)) {
    downloadAndLoadModel(appState.settings.modelKey);
  }
})();
