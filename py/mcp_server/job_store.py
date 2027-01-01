"""pages.json: the record of a moss_generate_pages job, kept in the folder of its pages.

It is written when the job starts and after every page, so that a job that was stopped (error, cancel, ComfyUI closed)
can go on with the pages that are missing. The file lies in the output folder, where anything can change it: nothing
read from it is trusted as a path, and the arguments are checked again before they are used.
"""

import itertools
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

try:
    import psutil       # comes with ComfyUI
except ImportError:
    psutil = None

VERSION = 2             # files of older releases have no version and do not hold everything that is needed
FILE = "pages.json"
MAX_BYTES = 20 * 1024 * 1024
JOB_ID = re.compile(r"[0-9]{8}_[0-9]{6}_[0-9a-f]{4}")

_lock = threading.Lock()
_written = {}           # folder -> number of the newest record written there
numbers = itertools.count(1)    # order of the records: writing threads can overtake each other


def owner():
    """This process, in a form that another ComfyUI with the same output folder can look up."""
    pid = os.getpid()
    return {"pid": pid, "started": psutil.Process(pid).create_time() if psutil else 0}


def runs_elsewhere(o):
    """Is the ComfyUI that wrote the record still running (and not this one)?"""
    try:
        pid = int(o["pid"])
        return bool(psutil) and pid != os.getpid() and abs(psutil.Process(pid).create_time() - float(o["started"])) < 2
    except (KeyError, TypeError, ValueError, OverflowError, psutil.Error if psutil else OSError):
        return False


def save(folder: Path, data: bytes, number: int):
    """Replace the record in one step: a crash leaves the old or the new one, never half a file."""
    with _lock:
        if number <= _written.get(str(folder), 0):
            return      # a newer record is already there
        folder.mkdir(parents=True, exist_ok=True)
        tmp = folder / f"{FILE}.{uuid.uuid4().hex[:8]}.tmp"
        try:
            tmp.write_bytes(data)
            for attempt in range(5):
                try:
                    os.replace(tmp, folder / FILE)
                    break
                except PermissionError:     # Windows: somebody is reading the file right now
                    if attempt == 4:
                        raise
                    time.sleep(0.1)
        finally:
            tmp.unlink(missing_ok=True)
        _written[str(folder)] = number


def load(folder: Path):
    """-> the record, or None when it is missing, damaged or too old"""
    p = folder / FILE
    try:
        if p.stat().st_size > MAX_BYTES:
            return None
        d = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    ok = (isinstance(d, dict) and d.get("version") == VERSION and isinstance(d.get("common"), dict)
          and isinstance(d.get("pages"), list) and d["pages"] and all(isinstance(x, dict) for x in d["pages"]))
    return d if ok else None


def folders(root: Path):
    """Job folders, newest first. -> [(job_id, folder)]"""
    out = []
    try:
        for p in root.iterdir():
            job_id = p.name[-20:]
            if JOB_ID.fullmatch(job_id) and p.is_dir() and p.resolve().is_relative_to(root):
                out.append((job_id, p))
    except OSError:
        pass
    return sorted(out, key=lambda x: x[0], reverse=True)


def find(root: Path, job_id: str):
    return next((p for i, p in folders(root) if i == job_id), None)


def find_key(root: Path, key: str):
    """-> (job_id, folder) of the newest job that was started with this request_key, or None"""
    for job_id, p in folders(root):
        d = load(p)
        if d and d.get("request_key") == key:
            return job_id, p
    return None
