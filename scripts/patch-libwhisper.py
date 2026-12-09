#!/usr/bin/env python3
"""Apply the PWA's three small, exact-match patches to CrispASR's browser libwhisper.js.

Every needle must occur exactly once; otherwise the script aborts so a changed upstream
build can never ship silently half-patched.

  1. ENV seed       - CRISPASR_MEL_SERIAL=1 (never spawn extra mel pthreads), still
                      overridable through the factory's Module.ENV.
  2. Module.HEAPU8  - exported (and refreshed whenever the views are rebuilt) because the
                      embind code reads Module.HEAPU8 and the PWA reports heap size from it.
  3. pthreadMainJs  - nested pthread workers must load libwhisper.js, not the script that
                      hosts the factory (asr-worker.js), or they recursively spawn workers.
"""
import sys

COMMON_PATCHES = [
    ("var ENV={};",
     'var ENV=Object.assign({"CRISPASR_MEL_SERIAL":"1"},Module["ENV"]||{});'),
    ("HEAPU8=new Uint8Array(b);",
     'HEAPU8=new Uint8Array(b);Module["HEAPU8"]=HEAPU8;'),
]

PTHREAD_PATCHES = [
    ("var pthreadMainJs=_scriptName;",
     'var pthreadMainJs=locateFile("libwhisper.js");'),
]

# Backport emscripten-core/emscripten#27242 for Emscripten 6.0.2 single-thread builds:
# WebKit (iOS/iPadOS Safari & CriOS) rejects TextDecoder.decode() on views over a
# resizable ArrayBuffer (from wasmMemory.toResizableBuffer()) with TypeError.
SINGLE_THREAD_PATCHES = [
    ("UTF8Decoder.decode(heapOrArray.subarray(idx,endPtr))",
     "UTF8Decoder.decode(heapOrArray.buffer.resizable?heapOrArray.slice(idx,endPtr):heapOrArray.subarray(idx,endPtr))"),
    ("UTF16Decoder.decode(HEAPU16.subarray(idx>>>0,endIdx>>>0))",
     "UTF16Decoder.decode(HEAPU16.buffer.resizable?HEAPU16.slice(idx>>>0,endIdx>>>0):HEAPU16.subarray(idx>>>0,endIdx>>>0))"),
]

args = sys.argv[1:]
single_thread = False
if args and args[0] == "--single-thread":
    single_thread = True
    args = args[1:]

if len(args) != 1:
    sys.exit("usage: patch-libwhisper.py [--single-thread] <path/to/libwhisper.js>")

path = args[0]
patches = (COMMON_PATCHES + SINGLE_THREAD_PATCHES) if single_thread else (COMMON_PATCHES + PTHREAD_PATCHES)
src = open(path, encoding="utf-8").read()
for needle, _ in patches:
    n = src.count(needle)
    if n != 1:
        sys.exit(f"patch aborted: expected exactly 1 occurrence of {needle!r}, found {n}")
for needle, repl in patches:
    src = src.replace(needle, repl, 1)
open(path, "w", encoding="utf-8").write(src)
print(f"patched {path} ({'single-thread' if single_thread else 'pthread'})")
