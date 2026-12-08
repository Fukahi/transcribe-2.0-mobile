#!/usr/bin/env python3
"""Reproducible Japanese ASR benchmark: Cohere Transcribe 2.0 Nano vs Whisper (ggml).

Every model is run through the *same* runtime (transcribe.cpp v0.6.0 Python
binding + libtranscribe.so / ggml CPU backend), on the same clips, with the same
thread count, greedy decoding, the same text normalisation and the same CER code.
Models run strictly one after another; each model gets its own fresh subprocess
so that VmHWM (peak RSS) is isolated per model.

Dataset : Google FLEURS `ja_jp` test split (CC-BY-4.0), downloaded from Hugging Face.
Clips   : the first CLIP_COUNT rows of test.tsv whose duration is in
          [MIN_DUR_S, MAX_DUR_S] (selection rule is deterministic; the chosen
          IDs are written to the JSON output).

Usage
-----
  python3 run_ja_benchmark.py \
      --runtime /path/to/cohere-transcribe-nano/runtime \
      --cohere-q4 /path/to/cohere-transcribe-2.0-nano-Q4_K_M.gguf \
      --cohere-q8 /path/to/cohere-transcribe-2.0-nano-Q8_0.gguf \
      --work-dir /tmp/ja-bench          # downloads Whisper models + audio here
      --out results_pixel8a.json
  # add --cleanup to delete --work-dir afterwards.

`--runtime` is the directory that contains `py/transcribe_cpp` and
`transcribe-native-linux-aarch64-cpu-vulkan/` (the transcribe.cpp v0.6.0
linux-aarch64 release; backend is forced to "cpu").

Only the Python standard library is required.
"""

from __future__ import annotations

import argparse
import array
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import time
import unicodedata
import urllib.request
from pathlib import Path

THREADS = 4
LANGUAGE = "ja"
CLIP_COUNT = 10
MIN_DUR_S = 6.0
MAX_DUR_S = 7.5

FLEURS_BASE = "https://huggingface.co/datasets/google/fleurs/resolve/main/data/ja_jp"
HF = "https://huggingface.co"

# key -> (display name, family, local path / (url, filename))
WHISPER_MODELS = {
    "whisper-small-q5_1": (
        "Whisper small (Q5_1)",
        f"{HF}/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    ),
    "whisper-large-v3-turbo-q5_0": (
        "Whisper large-v3-turbo (Q5_0)",
        f"{HF}/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    ),
    "kotoba-whisper-v2.0-q5_0": (
        "Kotoba-Whisper v2.0 (Q5_0)",
        f"{HF}/kotoba-tech/kotoba-whisper-v2.0-ggml/resolve/main/ggml-kotoba-whisper-v2.0-q5_0.bin",
    ),
}

# ----------------------------------------------------------------------------
# Text normalisation + CER (identical for every model)
# ----------------------------------------------------------------------------
_STRIP_RE = re.compile(r"[\s、。，．！？!?,.「」『』（）()\[\]・･…‥\-ー―〜~:：;；\"'“”‘’]+")


def normalize_ja(text: str) -> str:
    """NFKC, then drop whitespace and punctuation (、。！？「」『』・…,.!? etc.)."""
    text = unicodedata.normalize("NFKC", text)
    return _STRIP_RE.sub("", text)


def normalize_raw(text: str) -> str:
    """Punctuation-sensitive variant: NFKC + whitespace removal only (punctuation kept)."""
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


def levenshtein(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


# ----------------------------------------------------------------------------
# Dataset preparation
# ----------------------------------------------------------------------------
def prepare_dataset(work: Path) -> list[dict]:
    audio_dir = work / "audio"
    manifest_path = work / "manifest.json"
    if manifest_path.exists():
        return json.loads(manifest_path.read_text(encoding="utf-8"))
    audio_dir.mkdir(parents=True, exist_ok=True)

    tsv_path = work / "test.tsv"
    if not tsv_path.exists():
        print("[data] downloading FLEURS ja_jp test.tsv", flush=True)
        urllib.request.urlretrieve(f"{FLEURS_BASE}/test.tsv", tsv_path)

    picked: dict[str, dict] = {}
    for line in tsv_path.read_text(encoding="utf-8").splitlines():
        cols = line.split("\t")
        if len(cols) < 6:
            continue
        sid, fname, raw, _norm, _chars, nsamp = cols[:6]
        dur = int(nsamp) / 16000.0
        if MIN_DUR_S <= dur <= MAX_DUR_S and fname not in picked:
            picked[fname] = {"fleurs_id": int(sid), "file": fname, "ref": raw, "duration_s": round(dur, 3)}
        if len(picked) >= CLIP_COUNT:
            break

    if len(picked) < CLIP_COUNT:
        raise RuntimeError(f"selection rule matched only {len(picked)} clips")
    print(f"[data] streaming test.tar.gz (~430 MiB) and extracting {len(picked)} clips", flush=True)
    wanted = set(picked)
    found = 0
    with urllib.request.urlopen(f"{FLEURS_BASE}/audio/test.tar.gz") as resp:
        with tarfile.open(fileobj=resp, mode="r|gz") as tf:
            for member in tf:
                name = os.path.basename(member.name)
                if member.isfile() and name in wanted:
                    data = tf.extractfile(member).read()
                    (audio_dir / name).write_bytes(data)
                    found += 1
                    if found == len(wanted):
                        break
    if found != len(wanted):
        raise RuntimeError(f"only found {found}/{len(wanted)} clips in test.tar.gz")

    manifest = sorted(picked.values(), key=lambda c: c["fleurs_id"])
    for c in manifest:
        c["path"] = str(audio_dir / c["file"])
        c["duration_s"] = round(read_wav_f32(c["path"])[1], 3)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    return manifest


def download(url: str, dest: Path) -> None:
    if dest.exists():
        return
    print(f"[model] downloading {url}", flush=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url) as resp, open(tmp, "wb") as out:
        shutil.copyfileobj(resp, out, 1 << 20)
    tmp.rename(dest)


# ----------------------------------------------------------------------------
# Worker: runs in a fresh subprocess, one model, prints one JSON line
# ----------------------------------------------------------------------------
def vm_kib(key: str) -> int | None:
    with open("/proc/self/status") as f:
        for line in f:
            if line.startswith(key + ":"):
                return int(line.split()[1])
    return None


def read_wav_f32(path: str) -> tuple[array.array, float]:
    """Minimal RIFF reader for 16 kHz mono WAV (FLEURS ships IEEE-float32; PCM16 also handled)."""
    import struct
    data = Path(path).read_bytes()
    assert data[:4] == b"RIFF" and data[8:12] == b"WAVE", "not a WAV file"
    pos, fmt, pcm = 12, None, None
    while pos + 8 <= len(data):
        cid, size = data[pos:pos + 4], struct.unpack("<I", data[pos + 4:pos + 8])[0]
        body = data[pos + 8:pos + 8 + size]
        if cid == b"fmt ":
            fmt = struct.unpack("<HHIIHH", body[:16])  # tag, ch, rate, byterate, align, bits
        elif cid == b"data":
            pcm = body
        pos += 8 + size + (size & 1)
    tag, ch, rate, _, _, bits = fmt
    assert ch == 1 and rate == 16000, f"expected 16 kHz mono, got {rate} Hz x{ch}"
    if tag == 3 and bits == 32:
        out = array.array("f")
        out.frombytes(pcm[: len(pcm) // 4 * 4])
    elif tag == 1 and bits == 16:
        s16 = array.array("h")
        s16.frombytes(pcm[: len(pcm) // 2 * 2])
        out = array.array("f", (x / 32768.0 for x in s16))
    else:
        raise ValueError(f"unsupported WAV format tag={tag} bits={bits}")
    return out, len(out) / rate


def worker(args: argparse.Namespace) -> None:
    sys.path.insert(0, str(Path(args.runtime) / "py"))
    import transcribe_cpp as tc  # noqa: E402

    is_whisper = args.family == "whisper"
    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    clips = [(c, *read_wav_f32(c["path"])) for c in manifest]

    t0 = time.perf_counter()
    model = tc.Model(args.model, backend="cpu")
    session = tc.Session(model, n_threads=THREADS)
    load_s = time.perf_counter() - t0
    rss_after_load = vm_kib("VmRSS")

    # Greedy decoding for Whisper: temperature 0 and temperature fallback disabled.
    # (Cohere Transcribe is a plain greedy AED decoder.)
    family = tc.WhisperRunOptions(temperature=0.0, temperature_inc=0.0) if is_whisper else None

    def run_all(subset):
        out, total = [], 0.0
        for c, pcm, dur in subset:
            ts = time.perf_counter()
            res = session.run(pcm, language=LANGUAGE, timestamps="none", family=family)
            el = time.perf_counter() - ts
            total += el
            out.append({"file": c["file"], "duration_s": dur, "infer_s": el, "hyp": res.text.strip()})
        return out, total

    _, warm_total = run_all(clips[:1])  # 1 warm-up pass (first clip, discarded)
    results, infer_total = run_all(clips)  # measured pass over every clip

    print("JSON_RESULT:" + json.dumps({
        "model_file": os.path.basename(args.model),
        "size_mib": round(os.path.getsize(args.model) / 1048576, 1),
        "load_s": round(load_s, 3),
        "warmup_infer_s": round(warm_total, 3),
        "infer_s": round(infer_total, 3),
        "audio_s": round(sum(r["duration_s"] for r in results), 3),
        "peak_rss_mib": round(vm_kib("VmHWM") / 1024, 1),
        "rss_after_load_mib": round(rss_after_load / 1024, 1),
        "clips": results,
        "arch": getattr(model, "arch", None),
    }, ensure_ascii=False), flush=True)
    session.close()
    model.close()


# ----------------------------------------------------------------------------
# Orchestrator
# ----------------------------------------------------------------------------
def run_one(script: Path, args, key: str, name: str, family: str, model_path: Path, manifest_path: Path) -> dict:
    print(f"\n=== {name} ({model_path.name}) ===", flush=True)
    cmd = [sys.executable, "-I", str(script), "--worker", "--runtime", args.runtime, "--model", str(model_path),
           "--family", family, "--manifest", str(manifest_path)]
    p = subprocess.run(cmd, capture_output=True, text=True)
    line = next((l for l in p.stdout.splitlines() if l.startswith("JSON_RESULT:")), None)
    if p.returncode != 0 or line is None:
        print(p.stdout[-1500:], p.stderr[-1500:], file=sys.stderr)
        return {"key": key, "name": name, "error": f"worker failed rc={p.returncode}"}
    r = json.loads(line[len("JSON_RESULT:"):])
    r.update(key=key, name=name, family=family)
    return r


def score(r: dict, refs: dict[str, str]) -> None:
    edits = chars = raw_edits = raw_chars = 0
    for c in r["clips"]:
        rr, rh = normalize_raw(refs[c["file"]]), normalize_raw(c["hyp"])
        raw_edits += levenshtein(rr, rh)
        raw_chars += len(rr)
        ref_n, hyp_n = normalize_ja(refs[c["file"]]), normalize_ja(c["hyp"])
        d = levenshtein(ref_n, hyp_n)
        c["edits"], c["ref_len"] = d, len(ref_n)
        c["cer_pct"] = round(100 * d / len(ref_n), 2)
        c["ref"] = refs[c["file"]]
        edits += d
        chars += len(ref_n)
    r["cer_pct"] = round(100 * edits / chars, 2)
    r["raw_cer_pct"] = round(100 * raw_edits / raw_chars, 2)  # punctuation counted as errors
    r["edits"], r["ref_chars"] = edits, chars
    r["rtf"] = round(r["infer_s"] / r["audio_s"], 3)
    r["speed_x"] = round(r["audio_s"] / r["infer_s"], 2)


def hw_info() -> dict:
    info = {"machine": platform.machine(), "kernel": platform.release(), "python": platform.python_version()}
    try:
        for line in open("/proc/cpuinfo"):
            if line.startswith("Features"):
                f = line.split(":", 1)[1].split()
                info["cpu_features"] = [x for x in ("asimddp", "fphp", "asimdhp", "i8mm", "bf16", "sve") if x in f]
                break
    except OSError:
        pass
    return info


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--model", help=argparse.SUPPRESS)
    ap.add_argument("--family", help=argparse.SUPPRESS)
    ap.add_argument("--manifest", help=argparse.SUPPRESS)
    ap.add_argument("--runtime", required=True)
    ap.add_argument("--cohere-q4")
    ap.add_argument("--cohere-q8")
    ap.add_argument("--work-dir", default="ja-bench-work")
    ap.add_argument("--out", default="results_pixel8a.json")
    ap.add_argument("--only", help="comma-separated model keys to run")
    ap.add_argument("--fresh", action="store_true", help="ignore cached per-model results in --work-dir")
    ap.add_argument("--cleanup", action="store_true", help="delete --work-dir when finished")
    args = ap.parse_args()

    if args.worker:
        worker(args)
        return

    script = Path(__file__).resolve()
    work = Path(args.work_dir).resolve()
    work.mkdir(parents=True, exist_ok=True)
    manifest = prepare_dataset(work)
    manifest_path = work / "manifest.json"
    refs = {c["file"]: c["ref"] for c in manifest}

    plan = []
    if args.cohere_q4:
        plan.append(("cohere-nano-q4_k_m", "Cohere Transcribe 2.0 Nano (Q4_K_M)", "cohere", Path(args.cohere_q4)))
    if args.cohere_q8:
        plan.append(("cohere-nano-q8_0", "Cohere Transcribe 2.0 Nano (Q8_0)", "cohere", Path(args.cohere_q8)))
    for key, (name, url) in WHISPER_MODELS.items():
        dest = work / "models" / url.rsplit("/", 1)[1]
        dest.parent.mkdir(exist_ok=True)
        try:
            download(url, dest)
        except Exception as e:  # e.g. a repo that does not exist
            print(f"[model] skip {key}: {e}", file=sys.stderr)
            continue
        plan.append((key, name, "whisper", dest))
    if args.only:
        keep = set(args.only.split(","))
        plan = [p for p in plan if p[0] in keep]

    results = []
    cache = work / "results"
    cache.mkdir(exist_ok=True)
    for key, name, family, path in plan:  # strictly sequential
        cached = cache / f"{key}.json"
        if cached.exists() and not args.fresh:  # resume after an interrupted run
            r = json.loads(cached.read_text(encoding="utf-8"))
            score(r, refs)  # deterministic re-scoring of the stored transcripts
            print(f"\n=== {name}: reusing cached result ===", flush=True)
        else:
            r = run_one(script, args, key, name, family, path, manifest_path)
            if "error" not in r:
                score(r, refs)
                cached.write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
        if "error" not in r:
            print(f"  load {r['load_s']}s | infer {r['infer_s']}s for {r['audio_s']}s audio "
                  f"(RTF {r['rtf']}, {r['speed_x']}x) | peak RSS {r['peak_rss_mib']} MiB | CER {r['cer_pct']}%", flush=True)
        results.append(r)

    out = {
        "device": "Google Pixel 8a (Tensor G3), CPU only",
        "threads": THREADS,
        "language": LANGUAGE,
        "runtime": "transcribe.cpp v0.6.0 (libtranscribe.so + ggml CPU backend, backend=cpu)",
        "decoding": "greedy (Whisper: temperature=0, fallback off), timestamps=none, default PnC/style",
        "protocol": "1 warm-up pass on the first clip (discarded) + 1 measured pass over all clips; one fresh subprocess per model; sequential",
        "dataset": {
            "name": "google/fleurs ja_jp test (CC-BY-4.0)",
            "selection": f"first {CLIP_COUNT} rows of test.tsv with {MIN_DUR_S}s <= duration <= {MAX_DUR_S}s",
            "clips": [{k: c[k] for k in ("fleurs_id", "file", "duration_s", "ref")} for c in manifest],
        },
        "normalization": "cer_pct: NFKC, then remove whitespace and punctuation; raw_cer_pct: NFKC + whitespace removal only (punctuation counts). CER = sum(Levenshtein) / sum(ref chars)",
        "hardware": hw_info(),
        "results": results,
    }
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\nwrote {args.out}")
    if args.cleanup:
        shutil.rmtree(work, ignore_errors=True)
        print(f"removed {work}")


if __name__ == "__main__":
    main()
