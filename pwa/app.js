// オフライン文字起こし PWA (Cohere Transcribe 2.0 Nano + CrispASR WASM)
// 100% client-side, zero backend server, OPFS model cache + SHA-256 verification + IndexedDB recordings.

const APP_BUILD = "v11";
const TARGET_SR = 16000;
const MODEL_REV = "9a191d6b52e9f34aeb69411cb801c0ec4931f857";

const MODELS = {
  Q4_K: {
    key: "Q4_K",
    labelKey: "model.q4k",
    sizeLabel: "270.5 MB",
    fileName: "cohere-transcribe-2-nano-q4_k.gguf",
    url: `https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/${MODEL_REV}/cohere-transcribe-2-nano-q4_k.gguf`,
    expectedBytes: 283641920,
    expectedSha256: "8371a9b6f043166d2775094de78bf070f949959abb5739be247c5300b8deb3b6"
  },
  Q8_0: {
    key: "Q8_0",
    labelKey: "model.q8",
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
const SPEECH_RMS_THRESHOLD = 0.015; // recording-time "speaking" threshold
// Never demand more than the recording threshold: speech that recording flagged must survive pre-transcription trimming.
const TRIM_MAX_THRESHOLD = SPEECH_RMS_THRESHOLD;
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
  const def = { modelKey: "Q4_K", language: "ja", liveStreaming: true, threads: 4, uiLanguage: "ja" };
  const s = saved && typeof saved === "object" ? saved : {};
  if (migratedFlag !== "1") {
    return {
      settings: {
        ...def,
        language: s.language || def.language,
        modelKey: s.modelKey || def.modelKey,
        uiLanguage: normUiLang(s.uiLanguage)
      },
      persist: true
    };
  }
  // The hosted WASM pool is 4 threads; never exceed it
  return {
    settings: {
      ...def,
      ...s,
      threads: Math.max(1, Math.min(4, Number(s.threads) || def.threads)),
      uiLanguage: normUiLang(s.uiLanguage)
    },
    persist: false
  };
}
// ---- UI display language (ja / en) ----
const UI_LANGS = ["ja", "en"];
function normUiLang(v) {
  return v === "en" ? "en" : "ja";
}
const I18N = {
  ja: {
    "app.title": "オフライン文字起こし",
    "app.desc": "Cohere Transcribe 2.0 Nano をブラウザ内だけで完全オフライン実行する日本語音声文字起こしレコーダー（サーバー不要・PWA）",
    "splash.aria": "読み込み中",
    "splash.loading": "モデルを読み込み中...",
    "splash.downloading": "モデルをダウンロード中...",
    "home.importAudio": "音声ファイルを読み込み",
    "home.settings": "設定",
    "home.searchPlaceholder": "タイトル・本文から検索",
    "home.searchAria": "録音を検索",
    "home.searchClear": "検索をクリア",
    "home.emptyTitle": "まだ録音がありません",
    "home.emptyNoMatch": "一致する録音がありません",
    "home.emptySub": "下の「録音を開始」から完全オフラインで録音・文字起こしできます",
    "home.emptyNoMatchSub": "別のキーワードで検索してください",
    "home.startRecording": "録音を開始",
    "home.play": "再生",
    "home.warnIsolation": "互換モード（1 スレッド）で動作します。マルチスレッド高速化を使うには PC / Android の Chrome・Edge・Firefox で開いてください。",
    "import.fileDefault": "音声ファイル",
    "import.decoding": "音声をデコード中...",
    "import.transcribing": "文字起こし中...",
    "import.transcribingN": "文字起こし中 ({done}/{total})...",
    "import.cancelling": "中止しています...",
    "import.cancellingLong": "中止しています（実行中の区間の完了後に停止）...",
    "import.cancelAria": "インポートを中止",
    "model.prepEnv": "オフライン環境を準備中...",
    "model.preparing": "モデルを準備中...",
    "model.downloadingTitle": "モデルをダウンロード中...",
    "model.loadingSpinner": "読み込み中...",
    "model.loadTitle": "オフラインモデルを読み込む",
    "model.prepTitle": "オフライン音声モデルを準備",
    "model.loadDesc": "保存済みの {label} ({size}) をブラウザ内へ読み込みます。",
    "model.prepDesc": "Cohere Transcribe 2.0 Nano ({size}) をブラウザ内に 1 回だけ保存すると、以降ずっとオフラインで文字起こしできます。",
    "model.loadBtn": "モデルを読み込む ({key})",
    "model.downloadBtn": "ダウンロード ({size})",
    "model.fetching": "{label} を取得中...",
    "model.verifying": "SHA-256 整合性を検証中...",
    "model.saving": "ブラウザ内オフライン領域へ保存中...",
    "model.httpFail": "HTTP {status} でモデル取得に失敗",
    "model.tooBig": "モデルサイズが上限を超過しました",
    "model.incomplete": "ダウンロード不完全 ({got} / {want} bytes)",
    "model.shaFail": "モデルの SHA-256 検証に失敗しました",
    "model.prepFail": "モデル準備に失敗しました",
    "model.q4k": "Q4_K（軽量・スマホ推奨）",
    "model.q8": "Q8_0（高精度・PC向け）",
    "model.stored": "保存済み",
    "model.notStored": "未取得",
    "model.delete": "削除",
    "model.deleted": "{key} を削除しました",
    "worker.initEngine": "WASM 推論エンジンを初期化中...",
    "worker.placing": "モデルをメモリへ配置中...",
    "worker.initModel": "モデルを初期化中 ({threads}スレッド)...",
    "err.saveAborted": "保存が中断されました",
    "err.engine": "文字起こしエンジンでエラーが発生しました。ページを再読み込みしてもう一度お試しください（詳細は設定の診断ログ）",
    "err.timeout": "文字起こしが {sec} 秒以内に完了しませんでした（エンジンを再起動しました）",
    "err.interrupted": "前回の文字起こしが中断されました",
    "toast.loadModelFirst": "先にモデルを読み込んでください",
    "toast.noMic": "このブラウザではマイク入力が利用できません",
    "toast.micPermission": "マイク許可を確認してください: {msg}",
    "toast.tooShort": "録音が短すぎるため破棄しました",
    "toast.storageFail": "ストレージ保存に失敗しました（空き容量を確認してください）",
    "toast.busy": "別の文字起こしが完了するまでお待ちください",
    "toast.isolation": "高速処理モードを有効にできませんでした。再読み込みをお試しください",
    "toast.importCancelled": "インポートを中止しました",
    "toast.transcribeFailedRec": "文字起こしに失敗しました（録音は保存済み・再変換で再試行できます）",
    "toast.transcribeFailedNoSave": "文字起こしに失敗しました。ストレージ保存に失敗しました（空き容量を確認してください）",
    "toast.transcribeFailedAudio": "文字起こしに失敗しました（音声は保存済み・再変換で再試行できます）",
    "toast.partial": "一部のみ文字起こしできました ({done}/{total})。再変換で全体を再試行できます",
    "toast.importStopped": "インポートを中止しました（音声と完了済み {done}/{total} 区間を保存）",
    "toast.decodeFail": "音声ファイルを読み込めませんでした。対応形式か確認してください",
    "toast.nothingToCopy": "コピーするテキストがありません",
    "toast.copied": "クリップボードにコピーしました",
    "toast.copyFailed": "コピーに失敗しました",
    "toast.retranscribing": "再文字起こし中...",
    "toast.retransCancelled": "再変換を中止しました（元の文字起こしは変更されていません）",
    "toast.retransDone": "再変換完了 ({sec}s)",
    "toast.retransFailed": "再変換に失敗しました。もう一度お試しください",
    "toast.cancelled": "キャンセルしました",
    "rec.vadIdle": "音声待機中",
    "rec.vadSpeech": "発話検出",
    "rec.liveTitle": "ライブ文字起こし",
    "rec.preIdle": "先読み待機中",
    "rec.preOff": "先読みオフ",
    "rec.preBusy": "先読み変換中…",
    "rec.preCommitted": "{n}件 確定済み",
    "rec.livePlaceholder": "話しかけると、区切りごとに文字起こしがここへ確定していきます...",
    "rec.liveOffPlaceholder": "高速先読みはオフです。停止後にまとめて文字起こしします。",
    "rec.finalizing": "高精度で文字起こし中...",
    "rec.finalizingTick": "文字起こし中… ({sec}s)",
    "rec.stageNative": "ネイティブ推論中",
    "rec.stageWaitPre": "先読みの完了待ち",
    "rec.stageRemaining": "残りの音声",
    "rec.discard": "破棄",
    "rec.pause": "一時停止",
    "rec.resume": "再開",
    "rec.done": "完了して保存",
    "rec.discardConfirm": "録音を破棄しますか？",
    "speed.prefetch": "先読み{wait}",
    "common.cancel": "キャンセル",
    "detail.back": "戻る",
    "detail.rename": "名前変更",
    "detail.delete": "削除",
    "detail.copy": "コピー",
    "detail.copySrt": "SRTコピー",
    "detail.share": "共有",
    "detail.retranscribe": "再変換",
    "detail.retranscribeN": "再変換 ({done}/{total})",
    "detail.seek": "再生位置",
    "detail.playPause": "再生・一時停止",
    "detail.transcribing": "文字起こし中...",
    "detail.failed": "文字起こしに失敗しました。\n録音は保存されています。「再変換」で再試行できます。",
    "detail.cardFailed": "⚠ 文字起こしに失敗しました（開いて「再変換」で再試行）",
    "detail.empty": "音声が検出されませんでした",
    "detail.renamePrompt": "タイトルを編集",
    "detail.deleteConfirm": "この録音を完全に削除しますか？",
    "settings.title": "設定",
    "settings.model": "オンデバイスモデル (Cohere Transcribe 2.0 Nano)",
    "settings.recLang": "認識言語",
    "settings.langAuto": "自動",
    "settings.uiLang": "表示言語",
    "settings.liveTitle": "高速先読み文字起こし",
    "settings.liveSub": "発話の区切りで録音中に先読み変換。停止後の待ち時間をほぼゼロに",
    "settings.threads": "推論スレッド数（4 スレッド推奨・最大 4）",
    "settings.threads1": "1 スレッド",
    "settings.threads2": "2 スレッド",
    "settings.threads4": "4 スレッド",
    "settings.diag": "診断ログ",
    "settings.copyDiag": "診断ログをコピー",
    "settings.diagFooter": "オフライン文字起こし PWA ({build}) · COI:{coi} · WASM:{wasm} · Cohere Transcribe 2.0 Nano",
    "settings.wasmActive": "{n}スレッド稼働中",
    "settings.wasmIdle": "未読込"
  },
  en: {
    "app.title": "Offline Transcribe",
    "app.desc": "A fully offline speech transcription recorder that runs Cohere Transcribe 2.0 Nano entirely in your browser (no server, PWA)",
    "splash.aria": "Loading",
    "splash.loading": "Loading model...",
    "splash.downloading": "Downloading model...",
    "home.importAudio": "Import audio file",
    "home.settings": "Settings",
    "home.searchPlaceholder": "Search titles & transcripts",
    "home.searchAria": "Search recordings",
    "home.searchClear": "Clear search",
    "home.emptyTitle": "No recordings yet",
    "home.emptyNoMatch": "No matching recordings",
    "home.emptySub": "Tap \"Start recording\" below to record and transcribe fully offline",
    "home.emptyNoMatchSub": "Try a different keyword",
    "home.startRecording": "Start recording",
    "home.play": "Play",
    "home.warnIsolation": "Running in compatibility mode (1 thread). For faster multi-threaded inference, open in Chrome, Edge, or Firefox on desktop or Android.",
    "import.fileDefault": "Audio file",
    "import.decoding": "Decoding audio...",
    "import.transcribing": "Transcribing...",
    "import.transcribingN": "Transcribing ({done}/{total})...",
    "import.cancelling": "Cancelling...",
    "import.cancellingLong": "Cancelling (stops after the current segment finishes)...",
    "import.cancelAria": "Cancel import",
    "model.prepEnv": "Preparing offline environment...",
    "model.preparing": "Preparing model...",
    "model.downloadingTitle": "Downloading model...",
    "model.loadingSpinner": "Loading...",
    "model.loadTitle": "Load offline model",
    "model.prepTitle": "Set up the offline speech model",
    "model.loadDesc": "Loads the saved {label} ({size}) into the browser.",
    "model.prepDesc": "Save Cohere Transcribe 2.0 Nano ({size}) in your browser once, and transcribe offline from then on.",
    "model.loadBtn": "Load model ({key})",
    "model.downloadBtn": "Download ({size})",
    "model.fetching": "Fetching {label}...",
    "model.verifying": "Verifying SHA-256 integrity...",
    "model.saving": "Saving to offline browser storage...",
    "model.httpFail": "Model download failed (HTTP {status})",
    "model.tooBig": "Model size exceeded the limit",
    "model.incomplete": "Incomplete download ({got} / {want} bytes)",
    "model.shaFail": "Model SHA-256 verification failed",
    "model.prepFail": "Failed to prepare the model",
    "model.q4k": "Q4_K (Compact · Mobile)",
    "model.q8": "Q8_0 (High accuracy)",
    "model.stored": "Saved",
    "model.notStored": "Not downloaded",
    "model.delete": "Delete",
    "model.deleted": "{key} deleted",
    "worker.initEngine": "Initializing WASM inference engine...",
    "worker.placing": "Placing model in memory...",
    "worker.initModel": "Initializing model ({threads} threads)...",
    "err.saveAborted": "Save was interrupted",
    "err.engine": "The transcription engine hit an error. Reload the page and try again (details in Settings > Diagnostics)",
    "err.timeout": "Transcription did not finish within {sec} s (the engine was restarted)",
    "err.interrupted": "The previous transcription was interrupted",
    "toast.loadModelFirst": "Load the model first",
    "toast.noMic": "Microphone input isn't available in this browser",
    "toast.micPermission": "Check microphone permission: {msg}",
    "toast.tooShort": "Recording too short — discarded",
    "toast.storageFail": "Couldn't save to storage (check free space)",
    "toast.busy": "Please wait for the current transcription to finish",
    "toast.isolation": "Couldn't enable fast processing mode. Try reloading",
    "toast.importCancelled": "Import cancelled",
    "toast.transcribeFailedRec": "Transcription failed (recording saved — retry with Retranscribe)",
    "toast.transcribeFailedNoSave": "Transcription failed, and saving to storage failed (check free space)",
    "toast.transcribeFailedAudio": "Transcription failed (audio saved — retry with Retranscribe)",
    "toast.partial": "Only partly transcribed ({done}/{total}). Retry the whole file with Retranscribe",
    "toast.importStopped": "Import cancelled (audio and {done}/{total} finished segments saved)",
    "toast.decodeFail": "Couldn't read the audio file. Check that the format is supported",
    "toast.nothingToCopy": "Nothing to copy",
    "toast.copied": "Copied to clipboard",
    "toast.copyFailed": "Copy failed",
    "toast.retranscribing": "Retranscribing...",
    "toast.retransCancelled": "Retranscribe cancelled (original transcript unchanged)",
    "toast.retransDone": "Retranscribe done ({sec}s)",
    "toast.retransFailed": "Retranscribe failed. Please try again",
    "toast.cancelled": "Cancelled",
    "rec.vadIdle": "Listening",
    "rec.vadSpeech": "Speech detected",
    "rec.liveTitle": "Live transcript",
    "rec.preIdle": "Pre-transcription ready",
    "rec.preOff": "Pre-transcription off",
    "rec.preBusy": "Pre-transcribing…",
    "rec.preCommitted": "{n} committed",
    "rec.livePlaceholder": "Start speaking — each phrase is finalized here as you go...",
    "rec.liveOffPlaceholder": "Live pre-transcription is off. Everything is transcribed after you stop.",
    "rec.finalizing": "Transcribing with high accuracy...",
    "rec.finalizingTick": "Transcribing… ({sec}s)",
    "rec.stageNative": "Native inference",
    "rec.stageWaitPre": "Waiting for pre-transcription",
    "rec.stageRemaining": "Remaining audio",
    "rec.discard": "Discard",
    "rec.pause": "Pause",
    "rec.resume": "Resume",
    "rec.done": "Done & save",
    "rec.discardConfirm": "Discard this recording?",
    "speed.prefetch": "Pre-transcribed{wait}",
    "common.cancel": "Cancel",
    "detail.back": "Back",
    "detail.rename": "Rename",
    "detail.delete": "Delete",
    "detail.copy": "Copy",
    "detail.copySrt": "Copy SRT",
    "detail.share": "Share",
    "detail.retranscribe": "Retranscribe",
    "detail.retranscribeN": "Retranscribe ({done}/{total})",
    "detail.seek": "Playback position",
    "detail.playPause": "Play / pause",
    "detail.transcribing": "Transcribing...",
    "detail.failed": "Transcription failed.\nThe recording is saved. Retry with \"Retranscribe\".",
    "detail.cardFailed": "⚠ Transcription failed (open it and tap \"Retranscribe\" to retry)",
    "detail.empty": "No speech detected",
    "detail.renamePrompt": "Edit title",
    "detail.deleteConfirm": "Permanently delete this recording?",
    "settings.title": "Settings",
    "settings.model": "On-device model (Cohere Transcribe 2.0 Nano)",
    "settings.recLang": "Recognition language",
    "settings.langAuto": "Auto",
    "settings.uiLang": "Display language",
    "settings.liveTitle": "Live pre-transcription",
    "settings.liveSub": "Transcribes ahead at speech pauses while recording, so there's almost no wait after you stop",
    "settings.threads": "Inference threads (4 recommended · max 4)",
    "settings.threads1": "1 thread",
    "settings.threads2": "2 threads",
    "settings.threads4": "4 threads",
    "settings.diag": "Diagnostics",
    "settings.copyDiag": "Copy diagnostics",
    "settings.diagFooter": "Offline Transcribe PWA ({build}) · COI:{coi} · WASM:{wasm} · Cohere Transcribe 2.0 Nano",
    "settings.wasmActive": "{n} threads active",
    "settings.wasmIdle": "not loaded"
  }
};
let uiLang = "ja";
function t(key, vars) {
  const table = I18N[uiLang] || I18N.ja;
  let s = table[key] ?? I18N.ja[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  return s;
}
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const EN_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const JA_DAYS = ["日", "月", "火", "水", "木", "金", "土"];
// Default recording title: 12月8日 (21:49) / Dec 8 (21:49)
function formatDefaultTitle(ms, lang = uiLang) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return lang === "en"
    ? `${EN_MONTHS[d.getMonth()]} ${d.getDate()} (${hh}:${mm})`
    : `${d.getMonth() + 1}月${d.getDate()}日 (${hh}:${mm})`;
}
// Date subtitle: 12月8日(火) / Dec 8 (Tue)
function formatDateSub(ms, lang = uiLang) {
  const d = new Date(ms);
  return lang === "en"
    ? `${EN_MONTHS[d.getMonth()]} ${d.getDate()} (${EN_DAYS[d.getDay()]})`
    : `${d.getMonth() + 1}月${d.getDate()}日(${JA_DAYS[d.getDay()]})`;
}
// </pure-utils>

const $ = (id) => document.getElementById(id);
const modelLabel = (meta) => t(meta.labelKey);

const appState = {
  settings: loadSettings(),
  recordings: [],
  cachedModels: new Set(),
  modelReady: false,
  modelBusy: false,
  booting: true,
  splashPct: 5,
  splashCreepId: null,
  splashLabelKey: "splash.loading",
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

uiLang = normUiLang(appState.settings.uiLanguage);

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
  if (!("serviceWorker" in navigator)) {
    if (!window.crossOriginIsolated) {
      $("isolationWarn").classList.remove("hidden");
    }
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    if (!window.crossOriginIsolated) {
      $("modelCardTitle").textContent = t("model.prepEnv");
      $("downloadModelBtn").disabled = true;
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((r) => setTimeout(r, 2500))
      ]);
      if (navigator.serviceWorker.controller || reg.active) {
        if (sessionStorage.getItem("coiReloaded") !== "1") {
          sessionStorage.setItem("coiReloaded", "1");
          location.reload();
          return;
        }
      }
      $("isolationWarn").classList.remove("hidden");
    } else {
      sessionStorage.removeItem("coiReloaded");
      $("isolationWarn").classList.add("hidden");
    }
    return reg;
  } catch (e) {
    console.warn("SW registration failed:", e);
    if (!window.crossOriginIsolated) {
      $("isolationWarn").classList.remove("hidden");
    }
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
    tx.onabort = () => reject(tx.error || new Error(t("err.saveAborted")));
  });
}

// Atomic read-modify-write: get + put in ONE readwrite transaction. Resolves null (no write) if the record
// was deleted meanwhile, so a finished import/retranscribe can never resurrect it or clobber a concurrent rename.
async function dbUpdateIfExists(id, updater) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", "readwrite");
    const store = tx.objectStore("recordings");
    let result = null;
    const req = store.get(id);
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      result = updater({ ...cur }) || null;
      if (result) store.put(result);
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error(t("err.saveAborted")));
  });
}

async function dbDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("recordings", "readwrite");
    tx.objectStore("recordings").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error(t("err.saveAborted")));
  });
}

// =========================================================================
// Web Worker Bridge (CrispASR WASM)
// =========================================================================
// Friendly text shown in the UI; the raw error goes to the 診断ログ only.
const engineErrorText = () => t("err.engine");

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
    renderModelCard(engineErrorText());
    showToast(engineErrorText());
  };
  w.onmessage = (ev) => {
    if (appState.worker !== w) return;
    const msg = ev.data || {};
    if (msg.type === "status") {
      if (!appState.modelReady) {
        if (typeof msg.progress === "number") {
          setSplashMeter(msg.progress, "splash.loading", msg.progress >= 80 ? 96 : null);
        }
        $("modelCardTitle").textContent = t("model.preparing");
        $("modelSpinnerLabel").textContent = msg.key ? t(msg.key, msg.vars) : msg.message;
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
      setSplashMeter(100, "splash.loading");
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
        appState.finalizingStageText = t("rec.stageNative");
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
      updateDiag({
        stage: msg.failedStage ? `error@${msg.failedStage}` : "error",
        error: msg.message,
        heapMiB: typeof msg.heapMiB === "number" ? msg.heapMiB : undefined,
        recentLogs: Array.isArray(msg.recentLogs) ? msg.recentLogs : undefined
      });
      if (msg.reqId && appState.pendingRequests.has(msg.reqId)) {
        const p = appState.pendingRequests.get(msg.reqId);
        appState.pendingRequests.delete(msg.reqId);
        p.reject(new Error(msg.message));
      } else {
        appState.modelBusy = false;
        renderModelCard(engineErrorText());
        showToast(engineErrorText());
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
      const msg = t("err.timeout", { sec: Math.round(timeoutMs / 1000) });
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
  return total > 1
    ? t("import.transcribingN", { done: Math.min(done + 1, total), total })
    : t("import.transcribing");
}

async function downloadAndLoadModel(modelKey = appState.settings.modelKey) {
  if (appState.downloading || appState.modelBusy) return;
  if (!window.crossOriginIsolated) {
    // Non-COI environments (e.g. iOS/iPadOS browsers) fall back to the single-thread WASM build.
    $("isolationWarn").classList.remove("hidden");
  }

  const meta = MODELS[modelKey];
  if (!meta) return;

  appState.downloading = true;
  appState.modelReady = false;
  appState.splashPct = Math.max(appState.splashPct, 12);
  renderModelCard();
  setSplashMeter(18, "splash.loading", 36);

  try {
    let buffer = await readCachedModel(meta);
    if (buffer) {
      setSplashMeter(40, "splash.loading", 56);
      $("modelSpinnerLabel").textContent = t("model.verifying");
      const hash = await sha256Hex(buffer);
      if (hash !== meta.expectedSha256) {
        await deleteCachedModel(meta);
        buffer = null;
      }
    }

    if (!buffer) {
      setSplashMeter(0, "splash.downloading");
      $("modelCardTitle").textContent = t("model.downloadingTitle");
      $("modelSpinnerLabel").textContent = t("model.fetching", { label: modelLabel(meta) });
      $("modelProgressWrap").classList.remove("hidden");
      $("modelProgressBar").style.width = "0%";
      $("modelProgressText").textContent = `0.0 / ${(meta.expectedBytes / 1048576).toFixed(1)} MB`;

      const resp = await fetch(meta.url, { mode: "cors", credentials: "omit" });
      if (!resp.ok) throw new Error(t("model.httpFail", { status: resp.status }));

      const out = new Uint8Array(meta.expectedBytes);
      const reader = resp.body.getReader();
      let offset = 0;
      let lastUi = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > meta.expectedBytes) {
          throw new Error(t("model.tooBig"));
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
          setSplashMeter(pct * 0.78, "splash.downloading");
        }
      }

      if (offset !== meta.expectedBytes) {
        throw new Error(t("model.incomplete", { got: offset, want: meta.expectedBytes }));
      }

      setSplashMeter(80, "splash.loading");
      $("modelSpinnerLabel").textContent = t("model.verifying");
      const hash = await sha256Hex(out.buffer);
      if (hash !== meta.expectedSha256) {
        throw new Error(t("model.shaFail"));
      }

      setSplashMeter(84, "splash.loading");
      $("modelSpinnerLabel").textContent = t("model.saving");
      await saveCachedModel(meta, out.buffer);
      buffer = out.buffer;
      await refreshCachedModelSet();
    }

    appState.downloading = false;
    appState.modelBusy = true;
    renderModelCard();
    setSplashMeter(Math.max(appState.splashPct, 62), "splash.loading", 76);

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
    renderModelCard(err.message || t("model.prepFail"));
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
  if (label) appState.splashLabelKey = label;
  const splash = $("bootSplash");
  if (!splash) return;
  if (!visible) stopSplashCreep();
  splash.classList.toggle("is-hidden", !visible);
  const lbl = $("splashLabel");
  if (lbl && appState.splashLabelKey) lbl.textContent = t(appState.splashLabelKey);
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

// Recording is mutually exclusive with import / retranscribe (they share the single ASR worker and the UI).
function updateRecordBtn() {
  $("recordFab").disabled = !appState.modelReady || appState.importing || appState.retranscribing;
}

function renderModelCard(errMsg = null) {
  const meta = MODELS[appState.settings.modelKey];
  const card = $("modelCard");
  renderEnginePill();
  if (appState.modelReady) {
    syncBootSplash(false);
    card.classList.add("hidden");
    updateRecordBtn();
    return;
  }
  const loading = !errMsg && (appState.booting || appState.downloading || appState.modelBusy);
  if (loading) {
    syncBootSplash(true, appState.splashPct);
    card.classList.add("hidden");
    updateRecordBtn();
    return;
  }
  syncBootSplash(false);
  card.classList.remove("hidden");
  updateRecordBtn();

  const isCached = appState.cachedModels.has(meta.key);
  if (!appState.downloading && !appState.modelBusy) {
    $("modelSpinnerRow").classList.add("hidden");
    $("setupActions").classList.remove("hidden");
    $("modelCardTitle").textContent = isCached
      ? t("model.loadTitle")
      : t("model.prepTitle");
    $("modelCardDesc").textContent = isCached
      ? t("model.loadDesc", { label: modelLabel(meta), size: meta.sizeLabel })
      : t("model.prepDesc", { size: meta.sizeLabel });
    $("downloadModelBtn").textContent = isCached
      ? t("model.loadBtn", { key: meta.key })
      : t("model.downloadBtn", { size: meta.sizeLabel });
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
    return { text: t("speed.prefetch", { wait: w }), cls: "emerald" };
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
  $("emptyTitle").textContent = q ? t("home.emptyNoMatch") : t("home.emptyTitle");
  $("emptySub").textContent = q ? t("home.emptyNoMatchSub") : t("home.emptySub");

  for (const item of list) {
    const card = document.createElement("div");
    card.className = "rec-card";
    const isPlaying = appState.playingId === item.id && !appState.audioEl.paused;
    card.innerHTML = `
      <div class="rec-card-top">
        <div class="rec-card-title">${escapeHtml(item.title)}</div>
        <button class="icon-btn rec-card-play" aria-label="${t("home.play")}">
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
          ? `<div class="rec-card-preview pending">${t("import.transcribing")}</div>`
          : item.status === "error"
            ? `<div class="rec-card-preview pending">${t("detail.cardFailed")}</div>`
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
        <div class="model-opt-name">${modelLabel(meta)}</div>
        <div class="model-opt-sub">${meta.sizeLabel} · ${cached ? t("model.stored") : t("model.notStored")}</div>
      </div>
      <div class="model-opt-actions">
        ${cached ? `<button class="icon-btn del-model" title="${t("model.delete")}"><svg class="ic" viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5-1-1h-5l-1 1H5v2h14V4h-3.5z"/></svg></button>` : ""}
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
        showToast(t("model.deleted", { key: meta.key }));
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
    ? t("rec.preOff")
    : busy
      ? t("rec.preBusy")
      : appState.committedTexts.length
        ? t("rec.preCommitted", { n: appState.committedTexts.length })
        : t("rec.preIdle");
  renderLiveTranscript();
}

function renderLiveTranscript() {
  const el = $("liveTranscriptText");
  if (!el) return;
  if (!appState.committedTexts.length) {
    el.innerHTML = `<span class="muted">${
      appState.settings.liveStreaming
        ? t("rec.livePlaceholder")
        : t("rec.liveOffPlaceholder")
    }</span>`;
    return;
  }
  el.innerHTML =
    appState.committedTexts.map((txt) => `<span class="utt">${escapeHtml(txt)}</span>`).join("") +
    (appState.preTranscribeBusy ? `<span class="pending">${t("rec.preBusy")}</span>` : "");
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
  if (appState.importing || appState.retranscribing) {
    showToast(t("toast.busy"));
    return;
  }
  if (!appState.modelReady) {
    showToast(t("toast.loadModelFirst"));
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast(t("toast.noMic"));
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
    $("pauseLabel").textContent = t("rec.pause");
    $("pauseIcon").innerHTML = '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
    $("finalizingOverlay").classList.add("hidden");
    $("liveVadStatus").textContent = t("rec.vadIdle");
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

      const speaking = rms >= SPEECH_RMS_THRESHOLD;
      const vadEl = $("liveVadStatus");
      vadEl.textContent = speaking ? t("rec.vadSpeech") : t("rec.vadIdle");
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
    showToast(t("toast.micPermission", { msg: e.message }));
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
  if (appState.recTotalSamples >= TARGET_SR * 2 && !confirm(t("rec.discardConfirm"))) return;
  await cleanupAudioCapture();
  appState.recSession++; // orphan any in-flight pre-transcription result
  appState.recPcmChunks = [];
  resetStreamState();
  switchView("viewHome");
}

function renderFinalizingLabel() {
  const sec = ((performance.now() - appState.finalizingStartMs) / 1000).toFixed(1);
  $("finalizingLabel").textContent = t("rec.finalizingTick", { sec });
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
    showToast(t("toast.tooShort"));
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
    if (!draftSaved) showToast(t("toast.storageFail"));
  }

  const st = appState;
  try {
    // 2) A background pre-transcription may still be running: await it (no duplicate work / race)
    if (st.preTranscribePromise && st.preTranscribeBusy) {
      beginFinalizing(`${(pcm.length / TARGET_SR).toFixed(1)}s`, t("rec.stageWaitPre"));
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
          beginFinalizing(`${tailSec.toFixed(1)}s`, t("rec.stageRemaining"));
        } else {
          st.finalizingAudioSec = `${tailSec.toFixed(1)}s`;
          st.finalizingStageText = t("rec.stageRemaining");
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
        ? t("toast.transcribeFailedRec")
        : t("toast.transcribeFailedNoSave")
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
    showToast(t("toast.loadModelFirst"));
    return;
  }
  if (appState.importing || appState.retranscribing || appState.recActive || appState.recStarting) {
    showToast(t("toast.busy"));
    return;
  }
  appState.importing = true;
  updateRecordBtn();
  const title = file.name.replace(/\.[^.]+$/, "") || formatDefaultTitle(Date.now());
  showImportBanner(file.name || title, t("import.decoding"));
  setImportBanner(t("import.decoding"), null);
  const prog = newChunkProgress();
  let item = null;
  let persisted = false;
  try {
    const pcm = await decodeBlobTo16kMono(file);
    if (importCtl.cancelled) {
      showToast(t("toast.importCancelled"));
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
      persisted = true;
      requestPersistentStorage();
      appState.recordings = await dbGetAll();
      renderRecordingsList();
    } catch (e) {
      showToast(t("toast.storageFail"));
    }
    let failed = null;
    setImportBanner(chunkStageLabel(0, Math.max(1, chunkRanges(pcm.length, IMPORT_CHUNK_S * TARGET_SR).length)), 0);
    try {
      await transcribeChunked(pcm, appState.settings.language, prog, {
        isCancelled: () => importCtl.cancelled,
        onProgress: (done, total) => {
          setImportBanner(
            importCtl.cancelled ? t("import.cancelling") : chunkStageLabel(done, total),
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
      showToast(t("toast.transcribeFailedAudio"));
    } else {
      item.status = "done";
      delete item.errorMessage;
      if (failed) {
        updateDiag({ error: fmtErr(failed) });
        showToast(t("toast.partial", { done: prog.done, total: prog.total }));
      } else if (prog.cancelled) {
        showToast(t("toast.importStopped", { done: prog.done, total: prog.total }));
      }
    }
    let saved = item;
    if (persisted) {
      // Only touch the stored record if it still exists; keep concurrent edits (e.g. a rename).
      const done = item;
      saved = await dbUpdateIfExists(done.id, (cur) => {
        cur.transcript = done.transcript;
        cur.segments = done.segments;
        cur.inferenceMs = done.inferenceMs;
        cur.status = done.status;
        if (done.errorMessage) cur.errorMessage = done.errorMessage;
        else delete cur.errorMessage;
        return cur;
      });
    } else {
      await dbPut(item);
    }
    appState.recordings = await dbGetAll();
    renderRecordingsList();
    if (!saved) {
      // Deleted while transcribing: do not resurrect or navigate to it.
    } else if (!prog.cancelled && !appState.recActive && !appState.recStarting) {
      openDetail(saved.id);
    }
  } catch (e) {
    updateDiag({ error: fmtErr(e) });
    showToast(t("toast.decodeFail"));
  } finally {
    appState.importing = false;
    updateRecordBtn();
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
      ? t("import.transcribing")
      : item.status === "error"
        ? t("detail.failed")
        : t("detail.empty"));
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
    showToast(t("toast.nothingToCopy"));
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(t("toast.copied"));
  } catch {
    showToast(t("toast.copyFailed"));
  }
}

// =========================================================================
// Event Bindings & Boot
// =========================================================================
function syncSettingsUi() {
  document.querySelectorAll("#uiLangChips .filter-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.uiLang === uiLang);
  });
  document.querySelectorAll("#langChips .filter-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.lang === appState.settings.language);
  });
  const canMultiThread = Boolean(window.crossOriginIsolated);
  const shownThreads = canMultiThread ? appState.settings.threads : 1;
  document.querySelectorAll("#threadChips .filter-chip").forEach((b) => {
    const n = Number(b.dataset.threads);
    b.disabled = !canMultiThread && n > 1;
    b.classList.toggle("active", n === shownThreads);
  });
  $("liveToggle").checked = appState.settings.liveStreaming;
  renderEnginePill();
  const diag = $("diagFooter");
  if (diag) {
    const coi = window.crossOriginIsolated ? "ON" : "OFF";
    const wasm = appState.activeThreads
      ? t("settings.wasmActive", { n: appState.activeThreads })
      : t("settings.wasmIdle");
    diag.textContent = t("settings.diagFooter", { build: APP_BUILD, coi, wasm });
  }
  renderDiag();
}

// Applies the display language to every static [data-i18n*] element, <html lang>, <title>,
// and (when rerender) re-renders all dynamically generated text.
function applyUiLanguage(rerender = true) {
  document.documentElement.lang = uiLang;
  document.title = t("app.title");
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute("content", t("app.desc"));
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.setAttribute("title", t(el.dataset.i18nTitle));
  });
  if (!rerender) return;
  const splashLbl = $("splashLabel");
  if (splashLbl) splashLbl.textContent = t(appState.splashLabelKey);
  $("pauseLabel").textContent = appState.recPaused ? t("rec.resume") : t("rec.pause");
  const err = $("modelErrorText");
  renderModelCard(err.classList.contains("hidden") ? null : err.textContent);
  renderRecordingsList();
  renderSettingsModels();
  setPreStatus(appState.preTranscribeBusy);
  syncSettingsUi();
}

$("cancelInferBtn").addEventListener("click", () => {
  clearInterval(appState.finalizingTimerId);
  resetWorkerState(t("toast.cancelled"));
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
  $("pauseLabel").textContent = appState.recPaused ? t("rec.resume") : t("rec.pause");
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
  const next = prompt(t("detail.renamePrompt"), item.title);
  const trimmed = next && next.trim();
  if (!trimmed || trimmed === item.title) return;
  const saved = await dbUpdateIfExists(item.id, (cur) => ({ ...cur, title: trimmed }));
  appState.recordings = await dbGetAll();
  if (saved) {
    $("detailTitle").textContent = saved.title;
  } else if (appState.detailId === item.id) {
    appState.detailId = null;
    setScreen("home");
  }
  renderRecordingsList();
});

$("detailRetranscribeBtn").addEventListener("click", async () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item || !appState.modelReady) return;
  if (appState.retranscribing || appState.importing || appState.recActive || appState.recStarting) {
    showToast(t("toast.busy"));
    return;
  }
  appState.retranscribing = true;
  updateRecordBtn();
  $("detailRetranscribeBtn").disabled = true;
  const btnLabel = $("detailRetranscribeBtn").querySelector("span");
  const idleLabel = btnLabel ? btnLabel.textContent : t("detail.retranscribe");
  showImportBanner(item.title, t("import.decoding"));
  setImportBanner(t("import.decoding"), null);
  showToast(t("toast.retranscribing"));
  try {
    const pcm = await decodeBlobTo16kMono(item.wavBlob);
    const prog = newChunkProgress();
    // Re-run is always a full clean pass (VAD-trimmed 3-minute windows) for maximum accuracy
    await transcribeChunked(pcm, appState.settings.language, prog, {
      isCancelled: () => importCtl.cancelled,
      onProgress: (done, total) => {
        setImportBanner(
          importCtl.cancelled ? t("import.cancelling") : chunkStageLabel(done, total),
          total > 0 ? (done / total) * 100 : 0
        );
        if (btnLabel) btnLabel.textContent = total > 1 ? t("detail.retranscribeN", { done: Math.min(done + 1, total), total }) : idleLabel;
      }
    });
    if (prog.cancelled) {
      // Cancelled mid-way: keep the previous transcript and the WAV untouched
      showToast(t("toast.retransCancelled"));
      return;
    }
    const transcript = joinTranscripts(prog.texts);
    const saved = await dbUpdateIfExists(item.id, (cur) => {
      cur.transcript = transcript;
      cur.segments = prog.segments;
      cur.inferenceMs = prog.inferenceMs;
      cur.mode = "full";
      delete cur.waitMs;
      if (!cur.ampProfile) cur.ampProfile = computeAmpProfile(pcm);
      cur.modelKey = appState.settings.modelKey;
      cur.status = "done";
      delete cur.errorMessage;
      return cur;
    });
    appState.recordings = await dbGetAll();
    renderRecordingsList();
    if (!saved) return; // deleted while retranscribing: do not resurrect or navigate to it
    if (!appState.recActive && !appState.recStarting) openDetail(saved.id);
    showToast(t("toast.retransDone", { sec: (saved.inferenceMs / 1000).toFixed(2) }));
  } catch (e) {
    const msg = fmtErr(e);
    try {
      const saved = await dbUpdateIfExists(item.id, (cur) => {
        cur.status = "error";
        cur.errorMessage = msg;
        return cur;
      });
      appState.recordings = await dbGetAll();
      renderRecordingsList();
      if (saved && appState.detailId === item.id) openDetail(item.id);
    } catch {}
    updateDiag({ error: fmtErr(e) });
    showToast(t("toast.retransFailed"));
  } finally {
    appState.retranscribing = false;
    updateRecordBtn();
    $("detailRetranscribeBtn").disabled = false;
    const lbl = $("detailRetranscribeBtn").querySelector("span");
    if (lbl) lbl.textContent = t("detail.retranscribe");
    hideImportBanner();
  }
});

$("importBannerCancel").addEventListener("click", () => {
  if (!importCtl.active) return;
  importCtl.cancelled = true;
  $("importBannerCancel").disabled = true;
  $("importBannerStage").textContent = t("import.cancellingLong");
});

$("detailDeleteBtn").addEventListener("click", async () => {
  const item = appState.recordings.find((r) => r.id === appState.detailId);
  if (!item) return;
  if (!confirm(t("detail.deleteConfirm"))) return;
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

document.querySelectorAll("#uiLangChips .filter-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    uiLang = normUiLang(btn.dataset.uiLang);
    appState.settings.uiLanguage = uiLang;
    saveSettings();
    applyUiLanguage(true);
  });
});

document.querySelectorAll("#threadChips .filter-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.disabled || !window.crossOriginIsolated) return;
    const next = Number(btn.dataset.threads);
    if (next === appState.settings.threads) return;
    appState.settings.threads = next;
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
  applyUiLanguage(false);
  setSplashMeter(6, "splash.loading", 15);
  syncSettingsUi();
  renderModelCard();

  appState.recordings = await dbGetAll().catch(() => []);
  // A previous session may have died mid-inference: surface those recordings as retryable
  for (const r of appState.recordings) {
    if (r.status === "transcribing") {
      r.status = "error";
      r.errorMessage = t("err.interrupted");
      await dbPut(r).catch(() => {});
    }
  }
  await refreshCachedModelSet();
  renderRecordingsList();

  await bootstrapServiceWorker();

  // Auto-load model seamlessly under the boot splash if already cached offline
  if (appState.cachedModels.has(appState.settings.modelKey)) {
    appState.booting = false;
    downloadAndLoadModel(appState.settings.modelKey);
  } else {
    appState.booting = false;
    renderModelCard();
  }
})();
