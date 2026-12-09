"use strict";
// Run: node --test tests/pwa-utils.test.js
// Loads the DOM-free "pure-utils" block straight out of pwa/app.js (no copy, no bundler).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "pwa", "app.js"), "utf8");
const a = src.indexOf("// <pure-utils>");
const b = src.indexOf("// </pure-utils>");
assert.ok(a >= 0 && b > a, "pure-utils markers present in app.js");
const names = [
  "trimSilencePcm", "formatTrimDiag", "offsetSegments", "joinTranscripts", "advanceVadState",
  "shouldCommitUtterance", "findQuietCut", "sliceChunks", "computeAmpProfile", "profileFromSpans",
  "resampleBars", "migrateSettings", "PRE_MIN_SPEECH_MS", "PRE_MIN_SILENCE_MS", "PRE_MAX_UNCOMMITTED_MS",
  "TAIL_MIN_S", "IMPORT_CHUNK_S", "chunkRanges", "SPEECH_RMS_THRESHOLD", "TRIM_MAX_THRESHOLD", "I18N", "normUiLang", "t", "formatDefaultTitle", "formatDateSub"
];
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(a, b) + "\nthis.U = { " + names.join(", ") + " };", ctx);
const U = ctx.U;
const plain = (x) => JSON.parse(JSON.stringify(x)); // strip vm-context prototypes for deepEqual

const SR = 16000;
function noise(sec, amp, seed = 1) {
  const out = new Float32Array(Math.round(sec * SR));
  let x = seed;
  for (let i = 0; i < out.length; i++) {
    x = (x * 1664525 + 1013904223) >>> 0;
    out[i] = ((x / 4294967296) * 2 - 1) * amp;
  }
  return out;
}
function tone(sec, amp, hz = 220) {
  const out = new Float32Array(Math.round(sec * SR));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}
function cat(...parts) {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------------------------------------------------------------- trimSilencePcm
test("trimSilencePcm trims dead edges and keeps 160 ms padding", () => {
  const pcm = cat(noise(2, 0.002), tone(1, 0.3), noise(2, 0.002, 7));
  const t = U.trimSilencePcm(pcm, SR);
  assert.equal(t.trimmed, true);
  assert.equal(t.hasSpeech, true);
  assert.ok(Math.abs(t.outSec - 1.32) < 0.05, `outSec=${t.outSec}`);
  assert.ok(Math.abs(t.startSample / SR - 1.84) < 0.03, `start=${t.startSample / SR}`);
  assert.equal(t.startCs, Math.round((t.startSample / SR) * 100));
  assert.equal(t.pcm.length, t.endSample - t.startSample);
  assert.match(U.formatTrimDiag(t), /^trimmed 5\.0s -> 1\.3s$/);
});

test("trimSilencePcm falls back to the original when everything is below threshold", () => {
  const pcm = noise(3, 0.003);
  const t = U.trimSilencePcm(pcm, SR);
  assert.equal(t.trimmed, false);
  assert.equal(t.hasSpeech, false);
  assert.equal(t.pcm, pcm); // same object: untouched
  assert.equal(t.startCs, 0);
});

test("trimSilencePcm falls back when the kept span would be < 0.3 s", () => {
  // 0.28 s clip: whatever is kept can never reach 0.3 s => original returned untouched
  const tiny = cat(noise(0.08, 0.002), tone(0.1, 0.3), noise(0.1, 0.002, 3));
  const t = U.trimSilencePcm(tiny, SR);
  assert.equal(t.trimmed, false);
  assert.equal(t.pcm, tiny);
  assert.equal(t.startCs, 0);
  // a 20 ms click inside a long clip still keeps click + 2x160 ms padding (>= 0.3 s) => trimmed
  const click = cat(noise(2, 0.002), tone(0.02, 0.3), noise(2, 0.002, 3));
  const c = U.trimSilencePcm(click, SR);
  assert.equal(c.trimmed, true);
  assert.ok(c.outSec >= 0.3 && c.outSec < 0.4, `outSec=${c.outSec}`);
});

test("trimSilencePcm never drops quiet speech (rms ~0.015) and keeps a noisy floor workable", () => {
  const quiet = cat(noise(1, 0.002), tone(1, 0.021), noise(1, 0.002, 5)); // rms ~0.0148
  const t = U.trimSilencePcm(quiet, SR);
  assert.equal(t.hasSpeech, true);
  assert.ok(t.startSample / SR < 1.0 && t.endSample / SR > 2.0, "quiet tone fully inside kept span");
  // loud background (rms ~0.02) + speech: threshold must stay <= 0.03 so speech is retained
  const noisy = cat(noise(1, 0.035), tone(1, 0.2), noise(1, 0.035, 9));
  const n = U.trimSilencePcm(noisy, SR);
  assert.ok(n.threshold <= 0.03 + 1e-9);
  assert.ok(n.startSample / SR <= 1.0 && n.endSample / SR >= 2.0);
});

test("trimSilencePcm keeps continuous quiet speech (rms ~0.020) that recording flagged as speech", () => {
  const amp = 0.02 * Math.SQRT2; // sine RMS = amp / sqrt(2) = 0.020 >= recording threshold 0.015
  const quiet = tone(3, amp);
  const t = U.trimSilencePcm(quiet, SR);
  assert.equal(t.hasSpeech, true, "must not be dropped as silence");
  assert.ok(t.threshold <= U.SPEECH_RMS_THRESHOLD + 1e-9);
  assert.ok(U.TRIM_MAX_THRESHOLD <= U.SPEECH_RMS_THRESHOLD + 1e-9);
});

test("pwa/app.js has no single/double-quoted strings containing a literal ${", () => {
  // Tiny lexer: tracks '...', "...", `...${ ... }...` (nested) and comments; flags ${ inside ' or " strings.
  function findBad(code) {
    const bad = [];
    const stack = []; // template-expression brace depths
    let i = 0, line = 1;
    while (i < code.length) {
      const c = code[i];
      if (c === "\n") { line++; i++; continue; }
      if (c === "/" && code[i + 1] === "/") { while (i < code.length && code[i] !== "\n") i++; continue; }
      if (c === "/" && code[i + 1] === "*") { i += 2; while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { if (code[i] === "\n") line++; i++; } i += 2; continue; }
      if (c === "'" || c === '"') {
        const startLine = line; let j = i + 1, hit = false;
        while (j < code.length && code[j] !== c && code[j] !== "\n") { if (code[j] === "\\") j++; else if (code[j] === "$" && code[j + 1] === "{") hit = true; j++; }
        if (hit) bad.push(startLine);
        i = j + 1; continue;
      }
      if (c === "`") {
        i++;
        while (i < code.length && code[i] !== "`") {
          if (code[i] === "\\") { i += 2; continue; }
          if (code[i] === "\n") line++;
          if (code[i] === "$" && code[i + 1] === "{") { stack.push(0); i += 2; break; }
          i++;
        }
        if (code[i] === "`") i++;
        continue;
      }
      if (stack.length && c === "{") stack[stack.length - 1]++;
      if (stack.length && c === "}") {
        if (stack[stack.length - 1] === 0) {
          stack.pop(); i++;
          // resume template text
          while (i < code.length && code[i] !== "`") {
            if (code[i] === "\\") { i += 2; continue; }
            if (code[i] === "\n") line++;
            if (code[i] === "$" && code[i + 1] === "{") { stack.push(0); i += 2; break; }
            i++;
          }
          if (code[i] === "`") i++;
          continue;
        }
        stack[stack.length - 1]--;
      }
      i++;
    }
    return bad;
  }
  assert.deepEqual(findBad("const a = '${t(\"x\")}'; const b = `ok ${t(\"y\")}`;"), [1], "lexer flags the bug pattern");
  for (const f of ["app.js", "sw.js", "asr-worker.js"]) {
    const text = fs.readFileSync(path.join(__dirname, "..", "pwa", f), "utf8");
    assert.deepEqual(findBad(text), [], `${f}: quoted string with literal \${`);
  }
});

test("trimSilencePcm handles tiny buffers safely", () => {
  const t = U.trimSilencePcm(new Float32Array(10), SR);
  assert.equal(t.trimmed, false);
  assert.equal(t.pcm.length, 10);
});

// ---------------------------------------------------------------- segments / joins
test("offsetSegments shifts centisecond timestamps by trim start + chunk offset", () => {
  const out = U.offsetSegments([{ text: "あ", t0: 0, t1: 319 }, { text: "い", t0: 320, t1: 400 }], 584);
  assert.deepEqual(plain(out), [{ text: "あ", t0: 584, t1: 903 }, { text: "い", t0: 904, t1: 984 }]);
  assert.deepEqual(plain(U.offsetSegments(undefined, 5)), []);
});

test("joinTranscripts: no separator for Japanese, a space between ASCII words", () => {
  assert.equal(U.joinTranscripts(["今日は晴れです。", "", "明日は雨です。"]), "今日は晴れです。明日は雨です。");
  assert.equal(U.joinTranscripts(["Hello world.", "Next one"]), "Hello world. Next one");
  assert.equal(U.joinTranscripts([]), "");
});

// ---------------------------------------------------------------- chunking
test("sliceChunks copies only the requested range across chunk boundaries", () => {
  const chunks = [Float32Array.from([1, 2, 3]), Float32Array.from([4, 5]), Float32Array.from([6, 7, 8, 9])];
  assert.deepEqual(plain(Array.from(U.sliceChunks(chunks, 2, 7))), [3, 4, 5, 6, 7]);
  assert.deepEqual(plain(Array.from(U.sliceChunks(chunks, 0, 9))), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(plain(Array.from(U.sliceChunks(chunks, 5, 5))), []);
});

test("findQuietCut snaps to the quietest 100 ms near the end", () => {
  const pcm = cat(tone(1, 0.3), noise(0.1, 0.001), tone(1, 0.3)); // dip at ~1.05 s
  const cut = U.findQuietCut(pcm, SR, 3);
  assert.ok(Math.abs(cut / SR - 1.05) < 0.06, `cut=${cut / SR}`);
});

// Replays the exact logic of maybeStartPreTranscribe/runPreTranscribe/stop with a fake engine.
function simulateSession(parts, { busyMs = 0, failFirst = false } = {}) {
  const pcm = cat(...parts);
  const frame = 1360; // 85 ms @16k ~ a 4096@48k callback
  const chunks = [];
  const st = {
    speechRunMs: 0, silenceRunMs: 0, committedSampleOffset: 0, total: 0,
    committedTexts: [], committedSegments: [], busyUntilSample: -1, calls: []
  };
  let pending = null; // {end, start, trim, doneAtSample}
  let failures = 0;
  for (let pos = 0; pos < pcm.length; pos += frame) {
    const f = pcm.subarray(pos, Math.min(pcm.length, pos + frame));
    chunks.push(f);
    st.total += f.length;
    // complete in-flight work once "enough time" (busyMs of audio) has passed
    if (pending && st.total >= pending.doneAtSample) {
      if (failFirst && failures === 0) {
        failures++;
      } else {
        st.committedTexts.push(`utt${st.calls.length}`);
        st.committedSegments.push(...U.offsetSegments([{ text: "x", t0: 0, t1: Math.round(pending.trim.outSec * 100) }],
          Math.round((pending.start / SR) * 100) + pending.trim.startCs));
        st.committedSampleOffset = pending.end;
      }
      pending = null;
    }
    let rms = 0;
    for (let i = 0; i < f.length; i++) rms += f[i] * f[i];
    rms = Math.sqrt(rms / f.length);
    U.advanceVadState(st, (f.length / SR) * 1000, rms >= 0.015);
    if (pending) continue;
    const uncommittedMs = ((st.total - st.committedSampleOffset) / SR) * 1000;
    if (!U.shouldCommitUtterance(st, uncommittedMs)) continue;
    const start = st.committedSampleOffset;
    let end = st.total;
    let chunk = U.sliceChunks(chunks, start, end);
    if (st.silenceRunMs < U.PRE_MIN_SILENCE_MS) {
      const rel = U.findQuietCut(chunk, SR, 3);
      chunk = chunk.subarray(0, rel);
      end = start + rel;
    }
    st.speechRunMs = 0;
    st.silenceRunMs = 0;
    const trim = U.trimSilencePcm(chunk, SR);
    if (!trim.hasSpeech) { st.committedSampleOffset = end; continue; }
    st.calls.push({ start, end, trimSec: trim.outSec });
    pending = { start, end, trim, doneAtSample: st.total + Math.round((busyMs / 1000) * SR) };
  }
  if (pending) { // stop tapped while in flight: stop() awaits it
    st.committedTexts.push(`utt${st.calls.length}`);
    st.committedSegments.push(...U.offsetSegments([{ text: "x", t0: 0, t1: Math.round(pending.trim.outSec * 100) }],
      Math.round((pending.start / SR) * 100) + pending.trim.startCs));
    st.committedSampleOffset = pending.end;
  }
  return { st, pcm };
}

test("utterance chunking: commits after >=1.2s speech + >=0.55s silence, tail is the remainder", () => {
  const parts = [noise(1, 0.002), tone(2, 0.3), noise(1.2, 0.002, 2), tone(3, 0.3), noise(1.0, 0.002, 3), tone(0.6, 0.3)];
  const { st, pcm } = simulateSession(parts);
  assert.equal(st.calls.length, 2, JSON.stringify(st.calls));
  // first commit lands ~0.55 s into the first pause (speech ends at 3.0 s)
  assert.ok(st.calls[0].end / SR >= 3.5 && st.calls[0].end / SR < 3.75, `end0=${st.calls[0].end / SR}`);
  assert.ok(st.calls[1].start === st.calls[0].end, "second chunk starts exactly where first ended");
  assert.ok(st.calls[1].end / SR >= 7.7 && st.calls[1].end / SR < 7.95, `end1=${st.calls[1].end / SR}`);
  // dead lead-in (1 s of noise) trimmed from chunk 0: 2 s speech + 2*0.16 pad
  assert.ok(Math.abs(st.calls[0].trimSec - 2.32) < 0.06, `trim0=${st.calls[0].trimSec}`);
  // tail = remaining 0.6 s tone (+pause leftovers), >= 0.25 s and contains speech
  const tail = pcm.subarray(st.committedSampleOffset);
  assert.ok(tail.length / SR >= U.TAIL_MIN_S);
  assert.equal(U.trimSilencePcm(tail, SR).hasSpeech, true);
  // segment timestamps stay on the ORIGINAL timeline, monotonic and non-overlapping
  const [s0, s1] = st.committedSegments;
  assert.ok(Math.abs(s0.t0 / 100 - 0.84) < 0.05, `seg0.t0=${s0.t0}`);
  assert.ok(Math.abs(s0.t1 / 100 - 3.16) < 0.1, `seg0.t1=${s0.t1}`);
  assert.ok(s1.t0 >= s0.t1 - 20 && s1.t1 > s1.t0);
});

test("a short, quiet or isolated blip never triggers a commit (needs >=1.2 s speech)", () => {
  const { st } = simulateSession([noise(1, 0.002), tone(0.5, 0.3), noise(3, 0.002, 4), tone(0.4, 0.3), noise(2, 0.002, 5)]);
  assert.equal(st.calls.length, 0);
  assert.equal(st.committedSampleOffset, 0);
});

test("10 s of continuous speech forces a cut near a quiet point; only one chunk in flight", () => {
  const speech = cat(tone(5, 0.3), noise(0.15, 0.001, 8), tone(9, 0.3));
  const { st } = simulateSession([speech], { busyMs: 3000 });
  assert.ok(st.calls.length >= 1);
  assert.ok(st.calls[0].end / SR <= 12.2 + 3, `end0=${st.calls[0].end / SR}`);
  for (let i = 1; i < st.calls.length; i++) assert.equal(st.calls[i].start, st.calls[i - 1].end);
});

test("a failed pre-transcription does not advance the offset (audio stays in the tail/next chunk)", () => {
  const parts = [tone(2, 0.3), noise(1.2, 0.002), tone(2, 0.3), noise(1.2, 0.002, 2), tone(0.5, 0.3)];
  const { st } = simulateSession(parts, { failFirst: true, busyMs: 200 });
  assert.ok(st.calls.length >= 2);
  // second call starts at 0 again because the first failed => no audio was lost
  assert.equal(st.calls[1].start, 0);
});

// ---------------------------------------------------------------- amp profile
test("computeAmpProfile returns 40 bins in [0,1]; profileFromSpans falls back for old recordings", () => {
  const p = U.computeAmpProfile(cat(noise(2, 0.002), tone(2, 0.3)));
  assert.equal(p.length, 40);
  assert.ok(p.every((v) => v >= 0 && v <= 1));
  assert.ok(p[5] < 0.4 && p[35] > 0.8, `${p[5]} ${p[35]}`);
  const f = U.profileFromSpans([[0.25, 0.5]]);
  assert.equal(f.length, 40);
  assert.ok(f[15] > 0.4 && f[2] <= 0.1 + 1e-9);
  assert.equal(U.resampleBars(p, 32).length, 32);
  assert.equal(U.resampleBars(undefined, 8).length, 8);
});

// ---------------------------------------------------------------- settings migration
test("migrateSettings: pre-v11 settings are forced to threads=4 + liveStreaming ON and persisted", () => {
  const m = U.migrateSettings({ language: "en", modelKey: "Q8_0", threads: 1, liveStreaming: false }, null);
  assert.deepEqual(plain(m.settings), { modelKey: "Q8_0", language: "en", liveStreaming: true, threads: 4, uiLanguage: "ja" });
  assert.equal(m.persist, true);
  const empty = U.migrateSettings({}, null);
  assert.deepEqual(plain(empty.settings), { modelKey: "Q4_K", language: "ja", liveStreaming: true, threads: 4, uiLanguage: "ja" });
});

test("migrateSettings: after migration, user choices persist and threads are clamped to 1..4", () => {
  const keep = U.migrateSettings({ language: "auto", liveStreaming: false, threads: 2, modelKey: "Q4_K" }, "1");
  assert.equal(keep.persist, false);
  assert.equal(keep.settings.liveStreaming, false);
  assert.equal(keep.settings.threads, 2);
  assert.equal(U.migrateSettings({ threads: 99 }, "1").settings.threads, 4);
  assert.equal(U.migrateSettings({ threads: 0 }, "1").settings.threads, 4);
  assert.equal(U.migrateSettings(null, "1").settings.liveStreaming, true);
});

test("migrateSettings: uiLanguage defaults to ja and is clamped to ja|en (both migration paths)", () => {
  assert.equal(U.migrateSettings({}, "1").settings.uiLanguage, "ja");
  assert.equal(U.migrateSettings(null, null).settings.uiLanguage, "ja");
  assert.equal(U.migrateSettings({ uiLanguage: "en" }, "1").settings.uiLanguage, "en");
  assert.equal(U.migrateSettings({ uiLanguage: "en" }, null).settings.uiLanguage, "en");
  assert.equal(U.migrateSettings({ uiLanguage: "fr" }, "1").settings.uiLanguage, "ja");
  assert.equal(U.migrateSettings({ uiLanguage: 5 }, null).settings.uiLanguage, "ja");
  // an old saved blob without uiLanguage keeps every other user choice
  const old = U.migrateSettings({ language: "auto", liveStreaming: false, threads: 2, modelKey: "Q8_0" }, "1").settings;
  assert.deepEqual(plain(old), { modelKey: "Q8_0", language: "auto", liveStreaming: false, threads: 2, uiLanguage: "ja" });
  assert.equal(U.normUiLang("en"), "en");
  assert.equal(U.normUiLang(undefined), "ja");
});

test("I18N: ja and en tables have identical key sets and no empty values", () => {
  const ja = Object.keys(U.I18N.ja).sort();
  const en = Object.keys(U.I18N.en).sort();
  assert.deepEqual(ja.filter((k) => !en.includes(k)), [], "keys missing in en");
  assert.deepEqual(en.filter((k) => !ja.includes(k)), [], "keys missing in ja");
  for (const k of ja) {
    assert.ok(U.I18N.ja[k] && U.I18N.en[k], `empty translation for ${k}`);
    const vars = (v) => (v.match(/\{\w+\}/g) || []).sort().join(",");
    assert.equal(vars(U.I18N.en[k]), vars(U.I18N.ja[k]), `placeholder mismatch for ${k}`);
  }
});

test("I18N: every data-i18n* key in index.html and every t(\"...\") key in app.js exists", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "pwa", "index.html"), "utf8");
  const keys = new Set();
  for (const m of html.matchAll(/data-i18n(?:-placeholder|-aria|-title)?="([^"]+)"/g)) keys.add(m[1]);
  for (const m of src.matchAll(/\bt\("([\w.]+)"/g)) keys.add(m[1]);
  for (const m of src.matchAll(/"((?:splash|worker)\.\w+)"/g)) keys.add(m[1]);
  for (const m of src.matchAll(/labelKey: "([\w.]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size > 40);
  for (const k of keys) assert.ok(k in U.I18N.ja, `missing i18n key: ${k}`);
});

test("t(): switches language, interpolates vars and falls back to the key", () => {
  vm.runInContext('uiLang = "ja"', ctx);
  assert.equal(U.t("home.startRecording"), "録音を開始");
  assert.equal(U.t("import.transcribingN", { done: 2, total: 7 }), "文字起こし中 (2/7)...");
  vm.runInContext('uiLang = "en"', ctx);
  assert.equal(U.t("home.startRecording"), "Start recording");
  assert.equal(U.t("import.transcribingN", { done: 2, total: 7 }), "Transcribing (2/7)...");
  assert.equal(U.t("settings.uiLang"), "Display language");
  assert.equal(U.t("no.such.key"), "no.such.key");
  vm.runInContext('uiLang = "ja"', ctx);
});

test("date formatters follow the display language", () => {
  const ms = new Date(2026, 11, 8, 21, 49).getTime(); // Dec 8 2026 (Tue)
  assert.equal(U.formatDateSub(ms, "ja"), "12月8日(火)");
  assert.equal(U.formatDateSub(ms, "en"), "Dec 8 (Tue)");
  assert.equal(U.formatDefaultTitle(ms, "ja"), "12月8日 (21:49)");
  assert.equal(U.formatDefaultTitle(ms, "en"), "Dec 8 (21:49)");
});

test("app.js wiring: versions, flag key and defaults", () => {
  assert.match(src, /const APP_BUILD = "v11";/);
  assert.match(src, /const SETTINGS_FLAG = "ot_settings_v11";/);
  const workerSrc = fs.readFileSync(path.join(__dirname, "..", "pwa", "asr-worker.js"), "utf8");
  assert.match(workerSrc, /const WORKER_BUILD = "v12";/);
  assert.match(workerSrc, /USE_PTHREAD\s*\?\s*"\.\/wasm\/"\s*:\s*"\.\/wasm-st\/"/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "pwa", "sw.js"), "utf8"), /CACHE_NAME = "offline-transcribe-pwa-v20"/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "pwa", "sw.js"), "utf8"), /offline-transcribe-pwa-/); // prune filter keeps models-v1
});

test("chunkRanges: 3-minute windows, tiny tail folded into the previous window", () => {
  const C = U.IMPORT_CHUNK_S * SR;
  assert.equal(U.IMPORT_CHUNK_S, 180);
  assert.deepEqual(plain(U.chunkRanges(0, C)), []);
  assert.deepEqual(plain(U.chunkRanges(C, C)), [[0, C]]);
  assert.deepEqual(plain(U.chunkRanges(C + 5 * SR, C)), [[0, C], [C, C + 5 * SR]]);
  assert.deepEqual(plain(U.chunkRanges(C + SR, C)), [[0, C + SR]]); // 1 s tail merged
  const r = plain(U.chunkRanges(30 * 60 * SR, C));
  assert.equal(r.length, 10);
  assert.equal(r[9][1], 30 * 60 * SR);
  for (let i = 1; i < r.length; i++) assert.equal(r[i][0], r[i - 1][1]);
});

test("live pre-transcription timing constants are tuned for responsiveness", () => {
  assert.equal(U.PRE_MIN_SILENCE_MS, 550);
  assert.equal(U.PRE_MAX_UNCOMMITTED_MS, 10000);
});
