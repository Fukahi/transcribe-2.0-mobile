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

PATCHES = [
    ("var ENV={};",
     'var ENV=Object.assign({"CRISPASR_MEL_SERIAL":"1"},Module["ENV"]||{});'),
    ("HEAPU8=new Uint8Array(b);",
     'HEAPU8=new Uint8Array(b);Module["HEAPU8"]=HEAPU8;'),
    ("var pthreadMainJs=_scriptName;",
     'var pthreadMainJs=locateFile("libwhisper.js");'),
]

path = sys.argv[1]
src = open(path, encoding="utf-8").read()
for needle, _ in PATCHES:
    n = src.count(needle)
    if n != 1:
        sys.exit(f"patch aborted: expected exactly 1 occurrence of {needle!r}, found {n}")
for needle, repl in PATCHES:
    src = src.replace(needle, repl, 1)
open(path, "w", encoding="utf-8").write(src)
print(f"patched {path}")
