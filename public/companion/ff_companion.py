#!/usr/bin/env python3
"""
Format Factory Web Studio — Download Helper (Local + Cloud Ready)
Bridges the GitHub Pages web UI with yt-dlp + FFmpeg for downloading
audio or video from YouTube and 1,000+ supported sites.

- Locally: binds to 127.0.0.1:8787 and saves directly to any chosen Windows folder.
- In Cloud (when PORT env var is set): binds to 0.0.0.0:$PORT, streams files
  back to any user's browser, supports optional FF_API_KEY protection, and
  automatically cleans up temporary files after 30 minutes.
"""

import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "1.1.0"
IS_CLOUD = bool(os.environ.get("PORT")) or os.environ.get("FF_CLOUD_MODE") == "1"
HOST = os.environ.get("FF_HELPER_HOST") or ("0.0.0.0" if IS_CLOUD else "127.0.0.1")
PORT = int(os.environ.get("PORT") or os.environ.get("FF_HELPER_PORT") or "8787")
API_KEY = (os.environ.get("FF_API_KEY") or "").strip()

DEFAULT_DOWNLOAD_DIR = (
    os.path.join(tempfile.gettempdir(), "ff_cloud_downloads")
    if IS_CLOUD
    else str(Path.home() / "Downloads" / "FormatFactory")
)

COOKIES_FILE: str | None = None
_cookies_b64 = (os.environ.get("YT_COOKIES_B64") or "").strip()
if _cookies_b64:
    try:
        _cpath = os.path.join(tempfile.gettempdir(), "ff_yt_cookies.txt")
        with open(_cpath, "wb") as _cf:
            _cf.write(base64.b64decode(_cookies_b64))
        COOKIES_FILE = _cpath
    except Exception:
        COOKIES_FILE = None

JOBS_LOCK = threading.Lock()
JOBS: dict[str, dict] = {}
PROCS: dict[str, subprocess.Popen] = {}
JOB_TTL_SECONDS = 30 * 60


def get_ytdlp_cmd() -> list[str] | None:
    exe = shutil.which("yt-dlp")
    if exe:
        return [exe]
    try:
        res = subprocess.run(
            [sys.executable, "-m", "yt_dlp", "--version"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if res.returncode == 0:
            return [sys.executable, "-m", "yt_dlp"]
    except Exception:
        pass
    return None


def get_ytdlp_version() -> str | None:
    cmd = get_ytdlp_cmd()
    if not cmd:
        return None
    try:
        res = subprocess.run(cmd + ["--version"], capture_output=True, text=True, timeout=10)
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception:
        pass
    return None


def update_job(job_id: str, **fields):
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(fields)


def cleanup_loop():
    """Remove old cloud job files periodically to keep disk usage tiny."""
    while True:
        time.sleep(300)
        now = time.time()
        expired: list[tuple[str, str]] = []
        with JOBS_LOCK:
            for jid, job in list(JOBS.items()):
                if job.get("status") in ("done", "error", "cancelled"):
                    if now - float(job.get("createdAt", now)) > JOB_TTL_SECONDS:
                        expired.append((jid, job.get("jobDir", "")))
                        JOBS.pop(jid, None)
        for _, jdir in expired:
            if jdir and IS_CLOUD and os.path.isdir(jdir):
                shutil.rmtree(jdir, ignore_errors=True)


def run_download_job(job_id: str, payload: dict):
    cmd_base = get_ytdlp_cmd()
    if not cmd_base:
        update_job(
            job_id,
            status="error",
            error="yt-dlp is not installed. Run: python -m pip install -U yt-dlp",
        )
        return

    url = (payload.get("url") or "").strip()
    mode = payload.get("mode", "audio")
    audio_format = payload.get("audioFormat", "mp3")
    audio_quality = str(payload.get("audioQuality", "192")).replace("k", "").replace("K", "")
    video_quality = str(payload.get("videoQuality", "1080"))
    video_format = payload.get("videoFormat", "mp4")
    allow_playlist = bool(payload.get("allowPlaylist", False))

    if IS_CLOUD:
        save_dir = os.path.join(DEFAULT_DOWNLOAD_DIR, job_id)
    else:
        save_dir = (payload.get("saveDir") or "").strip() or DEFAULT_DOWNLOAD_DIR

    update_job(job_id, jobDir=save_dir)

    try:
        os.makedirs(save_dir, exist_ok=True)
    except Exception as exc:
        update_job(job_id, status="error", error=f"Cannot create folder '{save_dir}': {exc}")
        return

    args = [
        *cmd_base,
        "--newline",
        "--no-simulate",
        "--windows-filenames",
        "--progress",
        "--progress-template",
        "download:FFPROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
        "--print",
        "before_dl:FFTITLE|%(title)s",
        "--print",
        "after_move:FFFILE|%(filepath)s",
        "-P",
        save_dir,
        "-o",
        "%(title).120s [%(id)s].%(ext)s",
    ]

    if COOKIES_FILE and os.path.isfile(COOKIES_FILE):
        args += ["--cookies", COOKIES_FILE]

    if not allow_playlist:
        args.append("--no-playlist")

    if mode == "audio":
        ytdlp_audio_fmt = "vorbis" if audio_format == "ogg" else audio_format
        args += ["-x", "--audio-format", ytdlp_audio_fmt]
        if audio_format not in ("wav", "flac"):
            args += ["--audio-quality", f"{audio_quality}K"]
    else:
        if video_quality == "best":
            fmt_selector = "bestvideo+bestaudio/best"
        else:
            fmt_selector = (
                f"bestvideo[height<={video_quality}]+bestaudio/"
                f"best[height<={video_quality}]/best"
            )
        args += ["-f", fmt_selector, "--merge-output-format", video_format]

    args.append(url)
    update_job(job_id, status="downloading", progress=2)

    last_lines: list[str] = []
    saved_path: str | None = None

    try:
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"

        proc = subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
        )
        with JOBS_LOCK:
            PROCS[job_id] = proc

        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue

            if line.startswith("FFTITLE|"):
                title = line.split("|", 1)[1].strip()
                if title:
                    update_job(job_id, title=title)
                continue

            if line.startswith("FFFILE|"):
                fp = line.split("|", 1)[1].strip()
                if fp:
                    saved_path = fp
                continue

            if line.startswith("FFPROG|"):
                parts = line.split("|")
                if len(parts) >= 4:
                    pct_match = re.search(r"(\d+(?:\.\d+)?)", parts[1])
                    pct = float(pct_match.group(1)) if pct_match else 0.0
                    speed = parts[2].strip()
                    eta = parts[3].strip()
                    update_job(
                        job_id,
                        status="downloading",
                        progress=min(99, max(2, int(round(pct)))),
                        speed="" if speed in ("NA", "Unknown", "N/A") else speed,
                        eta="" if eta in ("NA", "Unknown", "N/A") else eta,
                    )
                continue

            if (
                line.startswith("[ExtractAudio]")
                or line.startswith("[Merger]")
                or line.startswith("[Fixup")
                or line.startswith("[VideoRemuxer]")
            ):
                update_job(job_id, status="processing", progress=96, speed="", eta="")
            elif "[download] Destination:" in line:
                maybe_path = line.split("Destination:", 1)[1].strip()
                if maybe_path:
                    saved_path = maybe_path
            elif "has already been downloaded" in line:
                m = re.search(r"\[download\]\s+(.+?)\s+has already been downloaded", line)
                if m:
                    saved_path = m.group(1).strip()

            last_lines.append(line)
            if len(last_lines) > 15:
                last_lines.pop(0)

        code = proc.wait()
        with JOBS_LOCK:
            was_cancelled = JOBS.get(job_id, {}).get("status") == "cancelled"
            PROCS.pop(job_id, None)

        if was_cancelled:
            return

        if code != 0:
            err_msg = " | ".join(last_lines[-3:]) or f"yt-dlp exited with code {code}"
            update_job(job_id, status="error", error=err_msg, speed="", eta="")
            return

        file_size = 0
        file_name = ""
        if saved_path and os.path.isfile(saved_path):
            file_size = os.path.getsize(saved_path)
            file_name = os.path.basename(saved_path)

        update_job(
            job_id,
            status="done",
            progress=100,
            speed="",
            eta="",
            savedPath="" if IS_CLOUD else (saved_path or save_dir),
            _internalPath=saved_path or "",
            fileName=file_name,
            fileSize=file_size,
        )
    except Exception as exc:
        with JOBS_LOCK:
            PROCS.pop(job_id, None)
        update_job(job_id, status="error", error=str(exc), speed="", eta="")


def pick_folder_native(initial_dir: str) -> str | None:
    if IS_CLOUD:
        return None
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        try:
            root.attributes("-topmost", True)
        except Exception:
            pass
        init = initial_dir if initial_dir and os.path.isdir(initial_dir) else str(Path.home())
        selected = filedialog.askdirectory(
            title="Select Download Folder — Format Factory Web",
            initialdir=init,
        )
        root.destroy()
        return selected or None
    except Exception:
        return None


class CompanionHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args):
        sys.stdout.write(f"[helper] {self.command} {self.path}\n")
        sys.stdout.flush()

    def _send_cors_headers(self):
        origin = self.headers.get("Origin") or "*"
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _check_auth(self, parsed_query: str) -> bool:
        if not API_KEY:
            return True
        hdr = (self.headers.get("X-API-Key") or "").strip()
        if hdr == API_KEY:
            return True
        qs = urllib.parse.parse_qs(parsed_query)
        qkey = (qs.get("key", [""])[0] or "").strip()
        return qkey == API_KEY

    def _send_json(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path in ("/", "/health"):
            self._send_json(
                200,
                {
                    "ok": True,
                    "service": "Format Factory Web Helper",
                    "version": VERSION,
                    "remote": IS_CLOUD,
                    "authRequired": bool(API_KEY),
                    "ytdlp": get_ytdlp_version(),
                    "ffmpeg": shutil.which("ffmpeg") is not None,
                    "defaultDir": "" if IS_CLOUD else DEFAULT_DOWNLOAD_DIR,
                },
            )
            return

        if not self._check_auth(parsed.query):
            self._send_json(401, {"error": "Invalid or missing API key"})
            return

        if path.startswith("/status/"):
            job_id = path.split("/status/", 1)[1]
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                snapshot = (
                    {k: v for k, v in job.items() if not k.startswith("_") and k != "jobDir"}
                    if job
                    else None
                )
            if not snapshot:
                self._send_json(404, {"error": "Job not found"})
                return
            self._send_json(200, snapshot)
            return

        if path.startswith("/file/"):
            job_id = path.split("/file/", 1)[1]
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                fp = (job.get("_internalPath") or job.get("savedPath")) if job else None
            if not fp or not os.path.isfile(fp):
                self._send_json(404, {"error": "File not found"})
                return
            size = os.path.getsize(fp)
            fname = os.path.basename(fp)
            encoded_name = urllib.parse.quote(fname)
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header(
                "Content-Disposition",
                f"attachment; filename*=UTF-8''{encoded_name}",
            )
            self.send_header("Content-Length", str(size))
            self.end_headers()
            with open(fp, "rb") as f:
                shutil.copyfileobj(f, self.wfile)
            return

        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if not self._check_auth(parsed.query):
            self._send_json(401, {"error": "Invalid or missing API key"})
            return

        if path == "/pick-folder":
            data = self._read_json()
            chosen = pick_folder_native(data.get("initialDir") or DEFAULT_DOWNLOAD_DIR)
            self._send_json(200, {"path": chosen})
            return

        if path == "/download":
            data = self._read_json()
            url = (data.get("url") or "").strip()
            if not url:
                self._send_json(400, {"error": "Missing URL"})
                return

            job_id = uuid.uuid4().hex[:12]
            job = {
                "id": job_id,
                "url": url,
                "status": "queued",
                "progress": 0,
                "speed": "",
                "eta": "",
                "title": "",
                "fileName": "",
                "savedPath": "",
                "_internalPath": "",
                "jobDir": "",
                "fileSize": 0,
                "error": None,
                "createdAt": time.time(),
            }
            with JOBS_LOCK:
                JOBS[job_id] = job

            t = threading.Thread(
                target=run_download_job, args=(job_id, data), daemon=True
            )
            t.start()
            self._send_json(200, {"jobId": job_id})
            return

        if path.startswith("/cancel/"):
            job_id = path.split("/cancel/", 1)[1]
            with JOBS_LOCK:
                proc = PROCS.get(job_id)
                if job_id in JOBS:
                    JOBS[job_id]["status"] = "cancelled"
            if proc:
                try:
                    proc.terminate()
                except Exception:
                    pass
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"error": "Not found"})


def main():
    os.makedirs(DEFAULT_DOWNLOAD_DIR, exist_ok=True)
    if IS_CLOUD:
        threading.Thread(target=cleanup_loop, daemon=True).start()

    server = ThreadingHTTPServer((HOST, PORT), CompanionHandler)
    ytdlp_ver = get_ytdlp_version() or "NOT INSTALLED"
    ffmpeg_ok = "OK" if shutil.which("ffmpeg") else "MISSING"
    mode_label = "CLOUD" if IS_CLOUD else "LOCAL"
    print("=" * 60)
    print(f"  Format Factory Web — Download Helper v{VERSION} ({mode_label})")
    print(f"  Listening on: http://{HOST}:{PORT}")
    print(f"  yt-dlp:       {ytdlp_ver}")
    print(f"  FFmpeg:       {ffmpeg_ok}")
    print(f"  Auth Key:     {'ENABLED' if API_KEY else 'OPEN'}")
    print(f"  Download dir: {DEFAULT_DOWNLOAD_DIR}")
    print("=" * 60)
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down helper...")
        server.server_close()


if __name__ == "__main__":
    main()
