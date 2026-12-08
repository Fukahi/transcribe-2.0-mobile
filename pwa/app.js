// オフライン文字起こし PWA (Cohere Transcribe 2.0 Nano + CrispASR WASM)
// 100% client-side, zero backend server, OPFS model cache + SHA-256 verification + IndexedDB recordings.

const APP_BUILD = "v11";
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

// <pure-utils> (DOM-free; unit-tested in Node via tests/pwa-utils.test.js)
const VAD_FRAME_MS = 20;
const TRIM_PAD_MS = 160;
const TRIM_MIN_KEEP_S = 0.3;
const TRIM_MIN_THRESHOLD = 0.012;
const TRIM_MAX_THRESHOLD = 0.03; // never demand more than this: quiet speech must survive
const PRE_MIN_SPEECH_MS = 1200;
const PRE_MIN_SILENCE_MS = 550;
const PRE_MAX_UNCOMMITTED_MS = 10000;
const TAIL_MIN_S = 0.25;
const IMPORT_CHUNK_S = 180; // long imports are transcribed in 3-minute windows
const IMPORT_MIN_TAIL_S = 2; // a shorter trailing window is merged into the previous one
const AMP_BINS = 40;

function frameRmsList(pcm, sampleRate, frameMs = VAD_FRAME_MS) {
  const frame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const n = Math.floor(pcm.length / frame);
  const out = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sq = 0;
    const base = f * frame;
    for (let i = 0; i < frame; i++) sq += pcm[base + i] * pcm[base + i];
    out[f] = Math.sqrt(sq / frame);
  }
  return { rms: out, frame };
}

// Trim dead leading/trailing silence (20 ms frame RMS, adaptive threshold, 160 ms padding).
// Safe by construction: if nothing is above threshold, or the result would be shorter than
// 0.3 s, the ORIGINAL pcm is returned untouched (never drop quiet speech).
function trimSilencePcm(pcm, sampleRate = 16000) {
  const total = pcm.length;
  const origSec = total / sampleRate;
  const untouched = (hasSpeech, noiseFloor = 0, threshold = 0) => ({
    pcm,
    startSample: 0,
    endSample: total,
    startCs: 0,
    trimmed: false,
    hasSpeech,
    noiseFloor,
    threshold,
    origSec,
    outSec: origSec
  });
  const { rms, frame } = frameRmsList(pcm, sampleRate);
  if (rms.length < 3) return untouched(false);

  const sorted = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.1)] || 0;
  const threshold = Math.min(TRIM_MAX_THRESHOLD, Math.max(TRIM_MIN_THRESHOLD, noiseFloor * 2.5));

  let first = -1;
  let last = -1;
  for (let f = 0; f < rms.length; f++) {
    if (rms[f] >= threshold) {
      if (first < 0) first = f;
      last = f;
    }
  }
  if (first < 0) return untouched(false, noiseFloor, threshold);

  const pad = Math.round((sampleRate * TRIM_PAD_MS) / 1000);
  const startSample = Math.max(0, first * frame - pad);
  const endSample = Math.min(total, (last + 1) * frame + pad);
  if ((endSample - startSample) / sampleRate < TRIM_MIN_KEEP_S) return untouched(true, noiseFloor, threshold);
  if (startSample === 0 && endSample === total) return untouched(true, noiseFloor, threshold);

  return {
    pcm: pcm.subarray(startSample, endSample),
    startSample,
    endSample,
    startCs: Math.round((startSample / sampleRate) * 100),
    trimmed: true,
    hasSpeech: true,
    noiseFloor,
    threshold,
    origSec,
    outSec: (endSample - startSample) / sampleRate
  };
}

function formatTrimDiag(t) {
  if (!t) return "-";
  return t.trimmed
    ? `trimmed ${t.origSec.toFixed(1)}s -> ${t.outSec.toFixed(1)}s`
    : t.hasSpeech
      ? `no trim (${t.origSec.toFixed(1)}s)`
      : `silent (${t.origSec.toFixed(1)}s, kept original)`;
}

// Shift whisper-style centisecond segments by offsetCs (trim start + chunk position).
function offsetSegments(segments, offsetCs) {
  return (segments || []).map((s) => ({
    text: s.text || "",
    t0: Number(s.t0 || 0) + offsetCs,
    t1: Number(s.t1 || 0) + offsetCs
  }));
}

// Split [0, total) into [start, end) windows of chunkSamples; a tiny tail is folded into the last window.
function chunkRanges(total, chunkSamples, minTailSamples = IMPORT_MIN_TAIL_S * 16000) {
  const out = [];
  if (!(total > 0) || !(chunkSamples > 0)) return out;
  for (let s = 0; s < total; s += chunkSamples) out.push([s, Math.min(total, s + chunkSamples)]);
  if (out.length > 1 && out[out.length - 1][1] - out[out.length - 1][0] < minTailSamples) {
    const tail = out.pop();
    out[out.length - 1][1] = tail[1];
  }
  return out;
}

// Join utterance transcripts: no separator for CJK, a single space between ASCII word edges.
function joinTranscripts(texts) {
  let out = "";
  for (const raw of texts) {
    const t = String(raw || "").trim();
    if (!t) continue;
    if (out && /[A-Za-z0-9.,!?;:]$/.test(out) && /^[A-Za-z0-9]/.test(t)) out += " ";
    out += t;
  }
  return out;
}

// Online utterance state machine, fed one audio callback at a time.
function advanceVadState(state, frameMs, speaking) {
  if (speaking) {
    state.speechRunMs += frameMs;
    state.silenceRunMs = 0;
  } else {
    state.silenceRunMs += frameMs;
  }
  return state;
}

// true => the pending (uncommitted) audio should be pre-transcribed now.
function shouldCommitUtterance(state, uncommittedMs) {
  if (state.speechRunMs >= PRE_MIN_SPEECH_MS && state.silenceRunMs >= PRE_MIN_SILENCE_MS) return true;
  return uncommittedMs >= PRE_MAX_UNCOMMITTED_MS && state.speechRunMs > 0;
}

// Pick the quietest 100 ms window inside the last `searchS` seconds (for forced long-utterance cuts).
function findQuietCut(pcm, sampleRate = 16000, searchS = 3) {
  const win = Math.round(sampleRate * 0.1);
  const from = Math.max(0, pcm.length - Math.round(sampleRate * searchS));
  let best = pcm.length;
  let bestE = Infinity;
  for (let i = from; i + win <= pcm.length; i += win) {
    let e = 0;
    for (let j = 0; j < win; j++) e += pcm[i + j] * pcm[i + j];
    if (e < bestE) {
      bestE = e;
      best = i + (win >> 1);
    }
  }
  return best;
}

// Copy only [start, end) out of a list of Float32 chunks (avoids re-concatenating the whole take).
function sliceChunks(chunks, start, end) {
  const out = new Float32Array(Math.max(0, end - start));
  let pos = 0;
  let o = 0;
  for (const c of chunks) {
    const cs = pos;
    const ce = pos + c.length;
    pos = ce;
    if (ce <= start) continue;
    if (cs >= end) break;
    const a = Math.max(start, cs) - cs;
    const b = Math.min(end, ce) - cs;
    out.set(c.subarray(a, b), o);
    o += b - a;
  }
  return out;
}

// Compact 40-bin amplitude envelope (0..1) stored on every recording for the card sparkline.
function computeAmpProfile(pcm, bins = AMP_BINS) {
  const out = new Array(bins).fill(0);
  if (!pcm || pcm.length < bins) return out;
  const per = pcm.length / bins;
  const raw = new Float32Array(bins);
  let max = 0;
  for (let b = 0; b < bins; b++) {
    const a = Math.floor(b * per);
    const e = Math.max(a + 1, Math.floor((b + 1) * per));
    let sq = 0;
    for (let i = a; i < e; i++) sq += pcm[i] * pcm[i];
    raw[b] = Math.sqrt(sq / (e - a));
    if (raw[b] > max) max = raw[b];
  }
  const ref = Math.max(0.02, max);
  for (let b = 0; b < bins; b++) out[b] = Math.round(Math.pow(Math.min(1, raw[b] / ref), 0.6) * 100) / 100;
  return out;
}

// Older recordings only have vadSpans: synthesize a plausible envelope from them.
function profileFromSpans(spans, bins = AMP_BINS) {
  const out = new Array(bins).fill(0.1);
  for (const [s, e] of spans || []) {
    for (let b = 0; b < bins; b++) {
      const c = (b + 0.5) / bins;
      if (c >= s && c <= e) out[b] = 0.45 + 0.4 * Math.abs(Math.sin(b * 1.7 + 0.6));
    }
  }
  return out;
}

function resampleBars(profile, n) {
  const out = new Array(n);
  const src = profile && profile.length ? profile : [0];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * src.length;
    const b = ((i + 1) / n) * src.length;
    let sum = 0;
    let cnt = 0;
    for (let k = Math.floor(a); k < Math.max(Math.floor(a) + 1, Math.ceil(b)); k++) {
      sum += src[Math.min(src.length - 1, k)];
      cnt++;
    }
    out[i] = sum / Math.max(1, cnt);
  }
  return out;
}

const SETTINGS_FLAG = "ot_settings_v11";
// Pure settings migration: older versions are upgraded to 4 threads with 高速先読み enabled.
function migrateSettings(saved, migratedFlag) {
  const def = { modelKey: "Q4_K", language: "ja", liveStreaming: true, threads: 4 };
  const s = saved && typeof saved === "object" ? saved : {};
  if (migratedFlag !== "1") {
    return {
      settings: { ...def, language: s.language || def.language, modelKey: s.modelKey || def.modelKey },
      persist: true
    };
  }
  // The hosted WASM pool is 4 threads; never exceed it
  return {
    settings: { ...def, ...s, threads: Math.max(1, Math.min(4, Number(s.threads) || def.threads)) },
    persist: false
  };
}
// </pure-utils>

const $ = (id) => document.getElementById(id);

const appState = {
  settings: loadSettings(),
  recordings: [],
  cachedModels: new Set(),
  modelReady: false,
  modelBusy: false,
  booting: true,
  splashPct: 5,
  splashCreepId: null,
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
    lastTrim: "-",
    prefetch: "-",
    recentLogs: []
  },
  // Recording
  recActive: false,
  recStarting: false,
  importing: false,
  retranscribing: false,
  recPaused: false,
  recSession: 0,
  recStartMs: 0,
  recTitle: "",
  recAmps: [],
  recPcmChunks: [],
  recTotalSamples: 0,
  recTimerId: null,
  recLastRms: 0,
  audioCtx: null,
  mediaStream: null,
  sourceNode: null,
  procNode: null,
  wakeLock: null,
  // Utterance-boundary pre-transcription (高速先読み文字起こし)
  committedSampleOffset: 0,
  committedSegments: [],
  committedTexts: [],
  speechRunMs: 0,
  silenceRunMs: 0,
  preTranscribeBusy: false,
  preTranscribePromise: null,
  preTranscribeFails: 0,
  preTranscribeInferMs: 0,
  preTranscribeChunks: 0,
  // Detail & playback
  detailId: null,
  audioEl: new Audio(),
  playingId: null,
  playPollId: null
};

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem("ot_settings") || "{}");
    const { settings, persist } = migrateSettings(saved, localStorage.getItem(SETTINGS_FLAG));
    if (persist) {
      localStorage.setItem("ot_settings", JSON.stringify(settings));
      localStorage.setItem(SETTINGS_FLAG, "1");
    }
    return settings;
  } catch {
    return migrateSettings({}, "1").settings;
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
      $("modelCardTitle").textContent = "オフライン環境を準備中...";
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

// Ask the browser not to evict the offline model / recordings under storage pressure.
function requestPersistentStorage() {
  try {
    navigator.storage?.persist?.().catch(() => {});
  } catch {}
}

async function saveCachedModel(meta, buffer) {
  if (await hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      const fh = await root.getFileHandle(meta.fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(buffer);
      await w.close();
      requestPersistentStorage();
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
    requestPersistentStorage();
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
    tx.onabort = () => reject(tx.error || new Error("保存が中断されました"));
  });
}

async function dbDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", "readwrite");
    tx.objectStore("recordings").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("保存が中断されました"));
  });
}

// =========================================================================
// Web Worker Bridge (CrispASR WASM)
// =========================================================================
// Friendly text shown in the UI; the raw error goes to the 診断ログ only.
const ENGINE_ERROR_TEXT = "文字起こしエンジンでエラーが発生しました。ページを再読み込みしてもう一度お試しください（詳細は設定の診断ログ）";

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
  if (typeof patch.trim === "string") d.lastTrim = patch.trim;
  if (typeof patch.prefetch === "string") d.prefetch = patch.prefetch;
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
    `vadTrim=${d.lastTrim}`,
    `prefetch=${d.prefetch} liveStreaming=${appState.settings.liveStreaming}`,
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
    renderModelCard(ENGINE_ERROR_TEXT);
    showToast(ENGINE_ERROR_TEXT);
  };
  w.onmessage = (ev) => {
    if (appState.worker !== w) return;
    const msg = ev.data || {};
    if (msg.type === "status") {
      if (!appState.modelReady) {
        if (typeof msg.progress === "number") {
          setSplashMeter(msg.progress, "モデルを読み込み中...", msg.progress >= 80 ? 96 : null);
        }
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
      setSplashMeter(100, "モデルを読み込み中...");
      syncSettingsUi();
      setTimeout(() => renderModelCard(), 180);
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
        renderModelCard(ENGINE_ERROR_TEXT);
        showToast(ENGINE_ERROR_TEXT);
      }
    }
  };
  w.onerror = (e) => {
    handleWorkerFailure("Worker error: " + ((e && e.message) || "load failed"));
  };
  w.onmessageerror = () => {
    handleWorkerFailure("Worker error: messageerror");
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
      const msg = `文字起こしが ${Math.round(timeoutMs / 1000)} 秒以内に完了しませんでした（エンジンを再起動しました）`;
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

// Clean pass over a whole clip: VAD-trim dead edges, transcribe, shift timestamps back onto the
// ORIGINAL timeline (so SRT stays accurate and playback keeps the untrimmed WAV).
async function transcribeClean(pcm, lang, timeoutMs, baseOffsetCs = 0) {
  const trim = trimSilencePcm(pcm, TARGET_SR);
  updateDiag({ trim: formatTrimDiag(trim) });
  const res = await workerTranscribe(trim.pcm, lang, timeoutMs);
  return {
    text: res.text || "",
    segments: offsetSegments(res.segments, trim.startCs + baseOffsetCs),
    inferenceMs: res.inferenceMs || 0,
    trim
  };
}

function transcribeTimeoutMs(audioSec) {
  return Math.max(90000, Math.round(30000 + audioSec * 4000));
}

// Transcribe a clip in 3-minute windows (each with VAD edge-trim), shifting timestamps onto the full
// timeline. `prog` is filled incrementally so a cancel/failure still exposes completed chunks.
function newChunkProgress() {
  return { texts: [], segments: [], inferenceMs: 0, done: 0, total: 0, cancelled: false };
}

async function transcribeChunked(pcm, lang, prog, { onProgress, isCancelled } = {}) {
  const ranges = chunkRanges(pcm.length, IMPORT_CHUNK_S * TARGET_SR);
  prog.total = ranges.length;
  for (let i = 0; i < ranges.length; i++) {
    if (isCancelled && isCancelled()) {
      prog.cancelled = true;
      break;
    }
    if (onProgress) onProgress(i, ranges.length);
    const [s, e] = ranges[i];
    const res = await transcribeClean(
      ranges.length === 1 ? pcm : pcm.subarray(s, e),
      lang,
      transcribeTimeoutMs((e - s) / TARGET_SR),
      Math.round((s / TARGET_SR) * 100)
    );
    prog.texts.push(res.text);
    for (const seg of res.segments) prog.segments.push(seg);
    prog.inferenceMs += res.inferenceMs;
    prog.done = i + 1;
  }
  if (onProgress && !prog.cancelled) onProgress(prog.total, prog.total);
  return prog;
}

// Decode an audio Blob/File straight to mono 16 kHz Float32 with minimal peak RAM:
// the AudioContext resamples to 16 kHz itself (when the browser allows), the encoded bytes are handed
// over without a copy, and channels are mixed directly into the final buffer in one pass.
async function decodeBlobTo16kMono(blob) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let ctx;
  try {
    ctx = new AudioCtx({ sampleRate: TARGET_SR });
  } catch {
    ctx = new AudioCtx(); // browser rejected a 16 kHz context: decode at native rate, downsample below
  }
  try {
    const arr = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr); // `arr` is consumed (no slice(0) duplicate)
    const len = decoded.length;
    const nch = decoded.numberOfChannels;
    const chans = [];
    for (let c = 0; c < nch; c++) chans.push(decoded.getChannelData(c));
    const inv = 1 / nch;
    if (decoded.sampleRate === TARGET_SR) {
      if (nch === 1) return new Float32Array(chans[0]);
      const out = new Float32Array(len);
      for (let c = 0; c < nch; c++) {
        const ch = chans[c];
        for (let i = 0; i < len; i++) out[i] += ch[i] * inv;
      }
      return out;
    }
    const ratio = decoded.sampleRate / TARGET_SR;
    const outLen = Math.floor(len / ratio);
    const out = new Float32Array(outLen);
    const mixAt = (idx) => {
      let a = 0;
      for (let c = 0; c < nch; c++) a += chans[c][idx];
      return a * inv;
    };
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      out[i] = mixAt(idx) * (1 - frac) + mixAt(Math.min(idx + 1, len - 1)) * frac;
    }
    return out;
  } finally {
    try {
      await ctx.close();
    } catch {}
  }
}

// ---- Persistent import progress banner (#importBanner at the top of the home list) ----
const importCtl = { active: false, cancelled: false };
function showImportBanner(name, stage) {
  importCtl.active = true;
  importCtl.cancelled = false;
  $("importBannerName").textContent = name;
  $("importBannerCancel").disabled = false;
  $("importBanner").classList.remove("hidden");
  setImportBanner(stage, 0);
}
function setImportBanner(stage, pct) {
  $("importBannerStage").textContent = stage;
  const bar = $("importBannerBar");
  if (pct == null) {
    bar.classList.add("indeterminate");
    bar.style.width = "";
  } else {
    bar.classList.remove("indeterminate");
    bar.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
  }
}
function hideImportBanner() {
  importCtl.active = false;
  $("importBanner").classList.add("hidden");
}
function chunkStageLabel(done, total) {
  return total > 1 ? `文字起こし中 (${Math.min(done + 1, total)}/${total})...` : "文字起こし中...";
}

async function downloadAndLoadModel(modelKey = appState.settings.modelKey) {
  if (appState.downloading || appState.modelBusy) return;
  if (!window.crossOriginIsolated) {
    $("isolationWarn").classList.remove("hidden");
    showToast("高速処理モードを有効にできませんでした。再読み込みをお試しください");
    return;
  }

  const meta = MODELS[modelKey];
  if (!meta) return;

  appState.downloading = true;
  appState.modelReady = false;
  appState.splashPct = Math.max(appState.splashPct, 12);
  renderModelCard();
  setSplashMeter(18, "モデルを読み込み中...", 36);

  try {
    let buffer = await readCachedModel(meta);
    if (buffer) {
      setSplashMeter(40, "モデルを読み込み中...", 56);
      $("modelSpinnerLabel").textContent = "SHA-256 整合性を検証中...";
      const hash = await sha256Hex(buffer);
      if (hash !== meta.expectedSha256) {
        await deleteCachedModel(meta);
        buffer = null;
      }
    }

    if (!buffer) {
      setSplashMeter(0, "モデルをダウンロード中...");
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
          setSplashMeter(pct * 0.78, "モデルをダウンロード中...");
        }
      }

      if (offset !== meta.expectedBytes) {
        throw new Error(`ダウンロード不完全 (${offset} / ${meta.expectedBytes} bytes)`);
      }

      setSplashMeter(80, "モデルを読み込み中...");
      $("modelSpinnerLabel").textContent = "SHA-256 整合性を検証中...";
      const hash = await sha256Hex(out.buffer);
      if (hash !== meta.expectedSha256) {
        throw new Error("モデルの SHA-256 検証に失敗しました");
      }

      setSplashMeter(84, "モデルを読み込み中...");
      $("modelSpinnerLabel").textContent = "ブラウザ内オフライン領域へ保存中...";
      await saveCachedModel(meta, out.buffer);
      buffer = out.buffer;
      await refreshCachedModelSet();
    }

    appState.downloading = false;
    appState.modelBusy = true;
    renderModelCard();
    setSplashMeter(Math.max(appState.splashPct, 62), "モデルを読み込み中...", 76);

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
// Drawing: multi-bar waveform sparkline / scrubber & mirrored studio ribbon
// =========================================================================
function setupCanvas(canvas, fallbackW, fallbackH) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || fallbackW;
  const h = canvas.clientHeight || fallbackH;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function recordingProfile(item) {
  return Array.isArray(item.ampProfile) && item.ampProfile.length >= 8
    ? item.ampProfile
    : profileFromSpans(item.vadSpans); // fallback for older recordings
}

// Thin vertical bars: slate = quiet, emerald = speech peaks, bright emerald (+ amber head) = played.
function drawWaveBars(canvas, profile, progress = 0, bars = 32) {
  const { ctx, w, h } = setupCanvas(canvas, 280, 34);
  const vals = resampleBars(profile, bars);
  const gap = Math.max(2, Math.min(4, w / bars / 2.2));
  const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
  const mid = h / 2;
  const headIdx = progress > 0 ? Math.min(bars - 1, Math.floor(progress * bars)) : -1;
  for (let i = 0; i < bars; i++) {
    const v = Math.max(0, Math.min(1, vals[i]));
    const bh = Math.max(3, v * (h - 2));
    const x = i * (barW + gap);
    let color;
    if (headIdx >= 0 && i === headIdx) color = "#FF6B3D";
    else if (headIdx >= 0 && i < headIdx) color = "#29C8FF";
    else if (v >= 0.5) color = "rgba(41,200,255,0.55)";
    else color = "#3A4560";
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, mid - bh / 2, barW, bh, barW / 2);
    ctx.fill();
  }
}

// Mirrored emerald ribbon: newest bars on the right, symmetrical about the centre line.
function drawWaveform() {
  const canvas = $("waveCanvas");
  if (!canvas || canvas.clientWidth === 0) return;
  const { ctx, w, h } = setupCanvas(canvas, 300, 140);
  const barW = 3;
  const gap = 3;
  const step = barW + gap;
  const mid = h / 2;
  const maxHalf = h * 0.4;

  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid + 0.5);
  ctx.lineTo(w, mid + 0.5);
  ctx.stroke();

  const maxSlots = Math.max(1, Math.floor((w - 16) / step));
  const vis = appState.recAmps.slice(-maxSlots);
  const rightEdge = w - 8;
  const paused = appState.recPaused;
  ctx.shadowColor = "rgba(41,200,255,0.55)";
  ctx.shadowBlur = paused ? 0 : 8;
  for (let i = 0; i < vis.length; i++) {
    const fromRight = vis.length - 1 - i;
    const x = rightEdge - fromRight * step - barW;
    if (x < 0) continue;
    const amp = Math.max(0, Math.min(1, vis[i]));
    const half = Math.max(1.5, amp * maxHalf);
    const age = fromRight / Math.max(1, maxSlots);
    const alpha = paused ? 0.3 : 0.25 + 0.75 * (1 - age);
    ctx.fillStyle = amp > 0.6 ? `rgba(140,232,255,${alpha})` : `rgba(41,200,255,${alpha})`;
    ctx.beginPath();
    ctx.roundRect(x, mid - half, barW, half * 2, barW / 2);
    ctx.fill();
  }
  ctx.shadowBlur = 0;
}

// =========================================================================
// Rendering Views
// =========================================================================
function switchView(name) {
  for (const id of ["viewHome", "viewRecording", "viewDetail"]) {
    $(id).classList.toggle("active", id === name);
  }
}

function renderEnginePill() {}

function stopSplashCreep() {
  if (appState.splashCreepId) {
    clearInterval(appState.splashCreepId);
    appState.splashCreepId = null;
  }
}

function setSplashMeter(pct, label = null, creepTo = null) {
  stopSplashCreep();
  const clamped = Math.max(0, Math.min(100, pct));
  appState.splashPct = clamped === 0 ? 0 : Math.max(appState.splashPct, clamped);
  syncBootSplash(true, appState.splashPct, label);
  if (typeof creepTo === "number" && creepTo > appState.splashPct) {
    appState.splashCreepId = setInterval(() => {
      if (appState.modelReady || appState.splashPct >= creepTo - 0.3) {
        stopSplashCreep();
        return;
      }
      appState.splashPct += Math.max(0.35, (creepTo - appState.splashPct) * 0.09);
      syncBootSplash(true, appState.splashPct, label);
    }, 120);
  }
}

function syncBootSplash(visible, pct = undefined, label = null) {
  const splash = $("bootSplash");
  if (!splash) return;
  if (!visible) stopSplashCreep();
  splash.classList.toggle("is-hidden", !visible);
  const lbl = $("splashLabel");
  if (lbl && label) lbl.textContent = label;
  const prog = $("splashProgress");
  if (!prog) return;
  if (!visible) {
    prog.classList.add("hidden");
  } else if (typeof pct === "number") {
    prog.classList.remove("hidden");
    const v = Math.max(0, Math.min(100, pct));
    $("splashProgressFill").style.width = `${v.toFixed(1)}%`;
    $("splashPct").textContent = `${Math.round(v)}%`;
  }
}

function renderModelCard(errMsg = null) {
  const meta = MODELS[appState.settings.modelKey];
  const card = $("modelCard");
  renderEnginePill();
  if (appState.modelReady) {
    syncBootSplash(false);
    card.classList.add("hidden");
    $("recordFab").disabled = false;
    return;
  }
  const loading = !errMsg && (appState.booting || appState.downloading || appState.modelBusy);
  if (loading) {
    syncBootSplash(true, appState.splashPct);
    card.classList.add("hidden");
    $("recordFab").disabled = true;
    return;
  }
  syncBootSplash(false);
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
      ? `保存済みの ${meta.label} (${meta.sizeLabel}) をブラウザ内へ読み込みます。`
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

function speedBadge(item) {
  if (item.mode === "prefetch") {
    const w = typeof item.waitMs === "number" ? ` ${(item.waitMs / 1000).toFixed(1)}s` : "";
    return { text: `先読み${w}`, cls: "emerald" };
  }
  if (item.inferenceMs > 0 && item.durationMs > 0) {
    const x = item.durationMs / item.inferenceMs;
    return { text: `${x.toFixed(1)}x`, cls: x >= 1 ? "emerald" : "" };
  }
  return null;
}

function renderRecordingsList() {
  const q = $("searchInput").value.trim().toLowerCase();
  $("searchClear").classList.toggle("hidden", !q);
  const list = appState.recordings.filter(
    (r) => !q || r.title.toLowerCase().includes(q) || (r.transcript || "").toLowerCase().includes(q)
  );
  const container = $("recordingsList");
  container.innerHTML = "";
  $("emptyState").classList.toggle("hidden", list.length > 0 || !appState.modelReady);

  for (const item of list) {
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
      <canvas class="spark-canvas"></canvas>
      <div class="rec-card-meta">${formatDateSub(item.createdAtMs)} · ${formatMmSs(item.durationMs)}</div>
      ${
        item.status === "transcribing"
          ? '<div class="rec-card-preview pending">文字起こし中...</div>'
          : item.status === "error"
            ? '<div class="rec-card-preview pending">⚠ 文字起こしに失敗しました（開いて「再変換」で再試行）</div>'
            : item.transcript
              ? `<div class="rec-card-preview">${escapeHtml(item.transcript)}</div>`
              : ""
      }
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
    requestAnimationFrame(() => drawWaveBars(canvas, recordingProfile(item), prog, 32));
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
// Recording & Utterance-Boundary Pre-Transcription (高速先読み文字起こし)
// =========================================================================
function resetStreamState() {
  const st = appState;
  st.committedSampleOffset = 0;
  st.committedSegments = [];
  st.committedTexts = [];
  st.speechRunMs = 0;
  st.silenceRunMs = 0;
  st.preTranscribeBusy = false;
  st.preTranscribePromise = null;
  st.preTranscribeFails = 0;
  st.preTranscribeInferMs = 0;
  st.preTranscribeChunks = 0;
}

function setPreStatus(busy) {
  const el = $("preStatus");
  if (!el) return;
  el.classList.toggle("busy", busy);
  $("preStatusText").textContent = !appState.settings.liveStreaming
    ? "先読みオフ"
    : busy
      ? "先読み変換中…"
      : appState.committedTexts.length
        ? `${appState.committedTexts.length}件 確定済み`
        : "先読み待機中";
  renderLiveTranscript();
}

function renderLiveTranscript() {
  const el = $("liveTranscriptText");
  if (!el) return;
  if (!appState.committedTexts.length) {
    el.innerHTML = `<span class="muted">${
      appState.settings.liveStreaming
        ? "話しかけると、区切りごとに文字起こしがここへ確定していきます..."
        : "高速先読みはオフです。停止後にまとめて文字起こしします。"
    }</span>`;
    return;
  }
  el.innerHTML =
    appState.committedTexts.map((t) => `<span class="utt">${escapeHtml(t)}</span>`).join("") +
    (appState.preTranscribeBusy ? '<span class="pending">先読み変換中…</span>' : "");
  el.scrollTop = el.scrollHeight;
}

// Called after every audio callback while recording. When an utterance (>= 1.2 s of speech) is
// followed by >= 0.7 s of silence (or 12 s pile up) it is transcribed in the background while
// recording continues. Only ONE chunk is ever in flight, so the worker queue can never pile up.
function maybeStartPreTranscribe() {
  const st = appState;
  if (!st.settings.liveStreaming || !st.recActive || st.preTranscribeBusy) return;
  if (!st.modelReady || st.preTranscribeFails >= 3) return;
  const uncommittedMs = ((st.recTotalSamples - st.committedSampleOffset) / TARGET_SR) * 1000;
  if (!shouldCommitUtterance(st, uncommittedMs)) return;

  const start = st.committedSampleOffset;
  let end = st.recTotalSamples;
  let chunk = sliceChunks(st.recPcmChunks, start, end);
  if (st.silenceRunMs < PRE_MIN_SILENCE_MS) {
    // Forced cut inside long speech: snap to the quietest recent 100 ms instead of mid-word
    const rel = findQuietCut(chunk, TARGET_SR, 3);
    chunk = chunk.subarray(0, rel);
    end = start + rel;
  }
  st.speechRunMs = 0;
  st.silenceRunMs = 0;
  runPreTranscribe(start, end, chunk);
}

function runPreTranscribe(start, end, chunk) {
  const st = appState;
  const session = st.recSession;
  const trim = trimSilencePcm(chunk, TARGET_SR);
  if (!trim.hasSpeech) {
    // Only noise/silence since the last boundary: just move the boundary, no inference needed
    st.committedSampleOffset = end;
    return;
  }
  st.preTranscribeBusy = true;
  setPreStatus(true);
  updateDiag({ trim: formatTrimDiag(trim) });
  const lang = st.settings.language;
  st.preTranscribePromise = (async () => {
    try {
      const res = await workerTranscribe(trim.pcm, lang, transcribeTimeoutMs(chunk.length / TARGET_SR));
      if (session !== st.recSession) return;
      const baseCs = Math.round((start / TARGET_SR) * 100) + trim.startCs;
      st.committedSegments.push(...offsetSegments(res.segments, baseCs));
      if (res.text) st.committedTexts.push(res.text);
      st.committedSampleOffset = end; // advance ONLY on success
      st.preTranscribeInferMs += res.inferenceMs || 0;
      st.preTranscribeChunks++;
      updateDiag({
        prefetch: `${st.preTranscribeChunks} chunks, ${(st.preTranscribeInferMs / 1000).toFixed(1)}s compute`
      });
    } catch {
      if (session === st.recSession) st.preTranscribeFails++;
    } finally {
      if (session === st.recSession) {
        st.preTranscribeBusy = false;
        setPreStatus(false);
      }
    }
  })();
}

async function startRecording() {
  if (appState.recStarting || appState.recActive) return;
  if (!appState.modelReady) {
    showToast("先にモデルを読み込んでください");
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast("このブラウザではマイク入力が利用できません");
    return;
  }

  stopPlayback();

  appState.recStarting = true;
  let stream = null;
  let ctx = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    ctx = new AudioCtx();
    if (ctx.state === "suspended") await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);

    appState.recSession++;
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
    resetStreamState();

    if ("wakeLock" in navigator) {
      navigator.wakeLock.request("screen").then((wl) => (appState.wakeLock = wl)).catch(() => {});
    }

    $("recTitle").textContent = appState.recTitle;
    $("recTimer").textContent = "00:00.0";
    $("recDot").classList.remove("paused");
    $("pauseLabel").textContent = "一時停止";
    $("pauseIcon").innerHTML = '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
    $("finalizingOverlay").classList.add("hidden");
    $("liveVadStatus").textContent = "待機中";
    $("liveVadStatus").classList.remove("speaking");
    $("liveDb").textContent = "-∞ dB";
    renderEnginePill();
    setPreStatus(false);
    switchView("viewRecording");
    requestAnimationFrame(drawWaveform);

    proc.onaudioprocess = (ev) => {
      if (!appState.recActive || appState.recPaused) return;
      const input = ev.inputBuffer.getChannelData(0);
      let sq = 0;
      for (let i = 0; i < input.length; i++) sq += input[i] * input[i];
      const rms = Math.sqrt(sq / input.length);
      const amp = Math.min(1, rms * 5.2);
      appState.recAmps.push(amp);
      if (appState.recAmps.length > 160) appState.recAmps.shift();
      drawWaveform();

      const speaking = rms >= 0.015;
      const vadEl = $("liveVadStatus");
      vadEl.textContent = speaking ? "発話検出" : "待機中";
      vadEl.classList.toggle("speaking", speaking);
      const db = rms > 0.00002 ? Math.max(-90, 20 * Math.log10(rms)) : -Infinity;
      $("liveDb").textContent = Number.isFinite(db) ? `${db.toFixed(0)} dB` : "-∞ dB";

      const pcm16k = downsampleTo16k(input, ctx.sampleRate);
      appState.recPcmChunks.push(pcm16k);
      appState.recTotalSamples += pcm16k.length;

      if (appState.settings.liveStreaming) {
        advanceVadState(appState, (input.length / ctx.sampleRate) * 1000, speaking);
        maybeStartPreTranscribe();
      }
    };

    src.connect(proc);
    proc.connect(ctx.destination);

    appState.recTimerId = setInterval(() => {
      const durMs = (appState.recTotalSamples / TARGET_SR) * 1000;
      $("recTimer").textContent = formatRecTimer(durMs);
    }, 80);
  } catch (e) {
    try { stream?.getTracks().forEach((t) => t.stop()); } catch {}
    try { await ctx?.close(); } catch {}
    if (appState.audioCtx === ctx) {
      appState.mediaStream = null;
      appState.audioCtx = null;
      appState.recActive = false;
    }
    showToast("マイク許可を確認してください: " + e.message);
  } finally {
    appState.recStarting = false;
  }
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
  if (appState.recTotalSamples >= TARGET_SR * 2 && !confirm("録音を破棄しますか？")) return;
  await cleanupAudioCapture();
  appState.recSession++; // orphan any in-flight pre-transcription result
  appState.recPcmChunks = [];
  resetStreamState();
  switchView("viewHome");
}

function renderFinalizingLabel() {
  const sec = ((performance.now() - appState.finalizingStartMs) / 1000).toFixed(1);
  const th = appState.activeThreads || appState.settings.threads;
  const stage = appState.finalizingStageText ? ` · ${appState.finalizingStageText}` : "";
  $("finalizingLabel").textContent =
    `文字起こし中… (${sec}s)`;
}

function beginFinalizing(audioLabel, stageText) {
  appState.finalizingAudioSec = audioLabel;
  appState.finalizingStageText = stageText || "";
  renderFinalizingLabel();
  clearInterval(appState.finalizingTimerId);
  appState.finalizingTimerId = setInterval(renderFinalizingLabel, 200);
  $("finalizingOverlay").classList.remove("hidden");
}

async function refreshRecordings() {
  appState.recordings = await dbGetAll();
  renderRecordingsList();
}

async function stopAndSaveRecording() {
  if (!appState.recActive) return;
  const stopTapMs = performance.now();
  $("pauseBtn").disabled = true;
  $("stopBtn").disabled = true;
  appState.finalizingStartMs = stopTapMs;
  await cleanupAudioCapture();

  const pcm = concatFloat32(appState.recPcmChunks);
  appState.recPcmChunks = [];
  if (pcm.length < TARGET_SR * 0.25) {
    showToast("録音が短すぎるため破棄しました");
    appState.recSession++;
    resetStreamState();
    $("pauseBtn").disabled = false;
    $("stopBtn").disabled = false;
    switchView("viewHome");
    return;
  }

  // 1) Persist the FULL raw WAV before any tail inference so audio is never lost
  const item = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    title: appState.recTitle,
    createdAtMs: appState.recStartMs,
    durationMs: Math.round((pcm.length / TARGET_SR) * 1000),
    wavBlob: encodeWavBlob(pcm),
    transcript: "",
    segments: [],
    vadSpans: computeSpeechSpans(pcm),
    ampProfile: computeAmpProfile(pcm),
    modelKey: appState.settings.modelKey,
    inferenceMs: 0,
    status: "transcribing"
  };
  let draftSaved = false;
  try {
    await dbPut(item);
    draftSaved = true;
    requestPersistentStorage();
    await refreshRecordings();
  } catch (e) {
    if (!draftSaved) showToast("ストレージ保存に失敗しました（空き容量を確認してください）");
  }

  const st = appState;
  try {
    // 2) A background pre-transcription may still be running: await it (no duplicate work / race)
    if (st.preTranscribePromise && st.preTranscribeBusy) {
      beginFinalizing(`${(pcm.length / TARGET_SR).toFixed(1)}s`, "先読みの完了待ち");
      await st.preTranscribePromise;
    }

    // 3) Transcribe ONLY the remaining tail (0 ms when it is silent / already committed)
    const tailStart = st.committedSampleOffset;
    const tailPcm = pcm.subarray(tailStart);
    const tailSec = tailPcm.length / TARGET_SR;
    const haveCommitted = st.committedTexts.length > 0 || tailStart > 0;
    let tailText = "";
    let tailSegments = [];
    let tailInferMs = 0;
    if (tailSec >= TAIL_MIN_S) {
      const trim = trimSilencePcm(tailPcm, TARGET_SR);
      updateDiag({ trim: formatTrimDiag(trim) });
      // Silent tail after committed speech => skip. Silent whole clip => still run the original.
      if (trim.hasSpeech || !haveCommitted) {
        if ($("finalizingOverlay").classList.contains("hidden")) {
          beginFinalizing(`${tailSec.toFixed(1)}s`, "残りの音声");
        } else {
          st.finalizingAudioSec = `${tailSec.toFixed(1)}s`;
          st.finalizingStageText = "残りの音声";
        }
        const res = await workerTranscribe(trim.pcm, st.settings.language, transcribeTimeoutMs(tailSec));
        const baseCs = Math.round((tailStart / TARGET_SR) * 100) + trim.startCs;
        tailText = res.text || "";
        tailSegments = offsetSegments(res.segments, baseCs);
        tailInferMs = res.inferenceMs || 0;
      }
    }

    // 4) Merge committed utterances + tail
    const texts = tailText ? [...st.committedTexts, tailText] : [...st.committedTexts];
    item.transcript = joinTranscripts(texts);
    item.segments = [...st.committedSegments, ...tailSegments];
    item.inferenceMs = st.preTranscribeInferMs + tailInferMs;
    item.mode = st.committedTexts.length > 0 ? "prefetch" : "full";
    item.waitMs = Math.round(performance.now() - stopTapMs);
    item.status = "done";
    delete item.errorMessage;
    await dbPut(item);
    await refreshRecordings();
    openDetail(item.id);
  } catch (err) {
    // Keep the WAV (and whatever was already committed); user can retry with 再変換
    const message = fmtErr(err);
    item.transcript = joinTranscripts(st.committedTexts);
    item.segments = [...st.committedSegments];
    item.status = "error";
    item.errorMessage = message;
    try {
      await dbPut(item);
      draftSaved = true;
      await refreshRecordings();
    } catch {}
    updateDiag({ error: message });
    showToast(
      draftSaved
        ? "文字起こしに失敗しました（録音は保存済み・再変換で再試行できます）"
        : "文字起こしに失敗しました。ストレージ保存に失敗しました（空き容量を確認してください）"
    );
    switchView("viewHome");
  } finally {
    clearInterval(appState.finalizingTimerId);
    $("finalizingOverlay").classList.add("hidden");
    $("pauseBtn").disabled = false;
    $("stopBtn").disabled = false;
    resetStreamState();
  }
}

async function importAudioFile(file) {
  if (!file) return;
  if (!appState.modelReady) {
    showToast("先にモデルを読み込んでください");
    return;
  }
  if (appState.importing || appState.retranscribing) {
    showToast("別の文字起こしが完了するまでお待ちください");
    return;
  }
  appState.importing = true;
  const title = file.name.replace(/\.[^.]+$/, "") || formatDefaultTitle(Date.now());
  showImportBanner(file.name || title, "デコード中...");
  setImportBanner("デコード中...", null);
  const prog = newChunkProgress();
  let item = null;
  try {
    const pcm = await decodeBlobTo16kMono(file);
    if (importCtl.cancelled) {
      showToast("インポートを中止しました");
      return;
    }

    item = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      title,
      createdAtMs: Date.now(),
      durationMs: Math.round((pcm.length / TARGET_SR) * 1000),
      wavBlob: encodeWavBlob(pcm),
      transcript: "",
      segments: [],
      vadSpans: computeSpeechSpans(pcm),
      ampProfile: computeAmpProfile(pcm),
      modelKey: appState.settings.modelKey,
      inferenceMs: 0,
      mode: "full",
      status: "transcribing"
    };
    // Persist the decoded audio first so a failed/timed-out transcription never loses the import.
    try {
      await dbPut(item);
      requestPersistentStorage();
      appState.recordings = await dbGetAll();
      renderRecordingsList();
    } catch (e) {
      showToast("ストレージ保存に失敗しました（空き容量を確認してください）");
    }
    let failed = null;
    setImportBanner(chunkStageLabel(0, Math.max(1, chunkRanges(pcm.length, IMPORT_CHUNK_S * TARGET_SR).length)), 0);
    try {
      await transcribeChunked(pcm, appState.settings.language, prog, {
        isCancelled: () => importCtl.cancelled,
        onProgress: (done, total) => {
          setImportBanner(
            importCtl.cancelled ? "中止しています..." : chunkStageLabel(done, total),
            total > 0 ? (done / total) * 100 : 0
          );
        }
      });
    } catch (e) {
      failed = e;
    }
    // Keep whatever chunks completed (also after a cancel or a mid-way failure).
    item.transcript = joinTranscripts(prog.texts);
    item.segments = prog.segments;
    item.inferenceMs = prog.inferenceMs;
    if (failed && prog.done === 0) {
      item.status = "error";
      item.errorMessage = fmtErr(failed);
      updateDiag({ error: item.errorMessage });
      showToast("文字起こしに失敗しました（音声は保存済み・再変換で再試行できます）");
    } else {
      item.status = "done";
      delete item.errorMessage;
      if (failed) {
        updateDiag({ error: fmtErr(failed) });
        showToast(`一部のみ文字起こしできました (${prog.done}/${prog.total})。再変換で全体を再試行できます`);
      } else if (prog.cancelled) {
        showToast(`インポートを中止しました（音声と完了済み ${prog.done}/${prog.total} 区間を保存）`);
      }
    }
    await dbPut(item);
    appState.recordings = await dbGetAll();
    renderRecordingsList();
    if (!prog.cancelled) openDetail(item.id);
  } catch (e) {
    updateDiag({ error: fmtErr(e) });
    showToast("音声ファイルを読み込めませんでした。対応形式か確認してください");
  } finally {
    appState.importing = false;
    hideImportBanner();
  }
}

// =========================================================================
// Detail & Audio Playback
// =========================================================================
function renderDetailPills(item) {
  $("detailPills").textContent = `${formatDateSub(item.createdAtMs)} · ${formatMmSs(item.durationMs)}`;
}

function openDetail(id) {
  const item = appState.recordings.find((r) => r.id === id);
  if (!item) return;
  appState.detailId = id;
  $("detailTitle").textContent = item.title;
  const hasText = Boolean(item.transcript);
  $("detailTranscript").textContent =
    item.transcript ||
    (item.status === "transcribing"
      ? "文字起こし中..."
      : item.status === "error"
        ? "文字起こしに失敗しました。\n録音は保存されています。「再変換」で再試行できます。"
        : "音声が検出されませんでした");
  $("detailTranscript").classList.toggle("dim", !hasText);
  $("detailDurTime").textContent = formatMmSs(item.durationMs);
  $("detailCurTime").textContent = "00:00";
  $("detailSeek").value = 0;
  renderDetailPills(item);

  switchView("viewDetail");
  requestAnimationFrame(() => drawWaveBars($("detailWave"), recordingProfile(item), 0, 48));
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
      if (item) drawWaveBars($("detailWave"), recordingProfile(item), prog, 48);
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
  renderEnginePill();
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
$("searchClear").addEventListener("click", () => {
  $("searchInput").value = "";
  renderRecordingsList();
  $("searchInput").focus();
});
$("importBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (e) => {
  const f = e.target.files?.[0];
  if (f) importAudioFile(f);
  e.target.value = "";
});

$("downloadModelBtn").addEventListener("click", () => downloadAndLoadModel());
$("recordFab").addEventListener("click", startRecording);
$("recDiscardBtn").addEventListener("click", discardRecording);
$("stopBtn").addEventListener("click", stopAndSaveRecording);

$("pauseBtn").addEventListener("click", () => {
  appState.recPaused = !appState.recPaused;
  $("recDot").classList.toggle("paused", appState.recPaused);
  $("pauseLabel").textContent = appState.recPaused ? "再開" : "一時停止";
  $("pauseIcon").innerHTML = appState.recPaused
    ? '<path d="M8 5v14l11-7z"/>'
    : '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
  drawWaveform();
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
  if (appState.retranscribing || appState.importing) {
    showToast("別の文字起こしが完了するまでお待ちください");
    return;
  }
  appState.retranscribing = true;
  $("detailRetranscribeBtn").disabled = true;
  const btnLabel = $("detailRetranscribeBtn").querySelector("span");
  const idleLabel = btnLabel ? btnLabel.textContent : "再変換";
  showImportBanner(item.title, "デコード中...");
  setImportBanner("デコード中...", null);
  showToast("再文字起こし中...");
  try {
    const pcm = await decodeBlobTo16kMono(item.wavBlob);
    const prog = newChunkProgress();
    // Re-run is always a full clean pass (VAD-trimmed 3-minute windows) for maximum accuracy
    await transcribeChunked(pcm, appState.settings.language, prog, {
      isCancelled: () => importCtl.cancelled,
      onProgress: (done, total) => {
        setImportBanner(
          importCtl.cancelled ? "中止しています..." : chunkStageLabel(done, total),
          total > 0 ? (done / total) * 100 : 0
        );
        if (btnLabel) btnLabel.textContent = total > 1 ? `再変換 (${Math.min(done + 1, total)}/${total})` : idleLabel;
      }
    });
    if (prog.cancelled) {
      // Cancelled mid-way: keep the previous transcript and the WAV untouched
      showToast("再変換を中止しました（元の文字起こしは変更されていません）");
      return;
    }
    item.transcript = joinTranscripts(prog.texts);
    item.segments = prog.segments;
    item.inferenceMs = prog.inferenceMs;
    item.mode = "full";
    delete item.waitMs;
    if (!item.ampProfile) item.ampProfile = computeAmpProfile(pcm);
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
    updateDiag({ error: fmtErr(e) });
    showToast("再変換に失敗しました。もう一度お試しください");
  } finally {
    appState.retranscribing = false;
    $("detailRetranscribeBtn").disabled = false;
    const lbl = $("detailRetranscribeBtn").querySelector("span");
    if (lbl) lbl.textContent = "再変換";
    hideImportBanner();
  }
});

$("importBannerCancel").addEventListener("click", () => {
  if (!importCtl.active) return;
  importCtl.cancelled = true;
  $("importBannerCancel").disabled = true;
  $("importBannerStage").textContent = "中止しています（実行中の区間の完了後に停止）...";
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
  renderEnginePill();
});

(async function boot() {
  // Show splash meter immediately on first paint
  setSplashMeter(6, "モデルを読み込み中...", 15);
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

  // Auto-load model seamlessly under the boot splash if already cached offline and isolated
  if (window.crossOriginIsolated && appState.cachedModels.has(appState.settings.modelKey)) {
    appState.booting = false;
    downloadAndLoadModel(appState.settings.modelKey);
  } else {
    appState.booting = false;
    renderModelCard();
  }
})();
