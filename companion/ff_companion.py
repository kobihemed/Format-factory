#!/usr/bin/env python3
"""
Format Factory Web Studio — Download Helper (Local + Cloud Ready)
Bridges the GitHub Pages web UI with yt-dlp + FFmpeg for downloading
audio or video from YouTube and 1,000+ supported sites.

- Locally: binds to 127.0.0.1:8787 and saves directly to any chosen folder.
- In Cloud (when PORT env var is set): binds to 0.0.0.0:$PORT, streams files
  (or zipped playlists) back to any user's browser, supports optional
  FF_API_KEY protection + YT_COOKIES_B64 for YouTube cloud auth, uses
  Deno/Node JS runtime when available, retries YouTube with alternate clients,
  and automatically cleans up temporary files after 30 minutes.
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
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "1.2.1"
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

# Cached at startup so GET /health responds in <1ms without spawning subprocesses
CACHED_YTDLP_CMD: list[str] | None = None
CACHED_YTDLP_VERSION: str | None = None
CACHED_FFMPEG_OK: bool = False
CACHED_JS_RUNTIME: str | None = None


def init_tool_cache():
    global CACHED_YTDLP_CMD, CACHED_YTDLP_VERSION, CACHED_FFMPEG_OK, CACHED_JS_RUNTIME
    CACHED_YTDLP_CMD = _detect_ytdlp_cmd()
    CACHED_YTDLP_VERSION = _detect_ytdlp_version(CACHED_YTDLP_CMD)
    CACHED_FFMPEG_OK = shutil.which("ffmpeg") is not None
    CACHED_JS_RUNTIME = _detect_js_runtime_name()


def _detect_ytdlp_cmd() -> list[str] | None:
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


def _detect_ytdlp_version(cmd: list[str] | None) -> str | None:
    if not cmd:
        return None
    try:
        res = subprocess.run(cmd + ["--version"], capture_output=True, text=True, timeout=10)
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception:
        pass
    return None


def _detect_js_runtime_name() -> str | None:
    if shutil.which("deno"):
        return "deno"
    if shutil.which("node"):
        return "node"
    return None


def get_ytdlp_cmd() -> list[str] | None:
    return CACHED_YTDLP_CMD or _detect_ytdlp_cmd()


def get_ytdlp_version() -> str | None:
    return CACHED_YTDLP_VERSION


def get_js_runtime_name() -> str | None:
    return CACHED_JS_RUNTIME


def is_youtube_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
        return "youtube.com" in host or "youtu.be" in host
    except Exception:
        return False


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


def build_ytdlp_args(
    cmd_base: list[str],
    url: str,
    save_dir: str,
    mode: str,
    audio_format: str,
    audio_quality: str,
    video_quality: str,
    video_format: str,
    allow_playlist: bool,
    extra_args: list[str] | None = None,
) -> list[str]:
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

    js_rt = get_js_runtime_name()
    if js_rt:
        args += ["--js-runtimes", js_rt]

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
        if video_format == "mp4":
            if video_quality == "best":
                fmt_selector = (
                    "bestvideo[vcodec^=avc1]+bestaudio[ext=m4a]/"
                    "bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
                    "bestvideo+bestaudio/best"
                )
            else:
                fmt_selector = (
                    f"bestvideo[height<={video_quality}][vcodec^=avc1]+bestaudio[ext=m4a]/"
                    f"bestvideo[height<={video_quality}][ext=mp4]+bestaudio[ext=m4a]/"
                    f"bestvideo[height<={video_quality}]+bestaudio/"
                    f"best[height<={video_quality}]/best"
                )
        else:
            if video_quality == "best":
                fmt_selector = "bestvideo+bestaudio/best"
            else:
                fmt_selector = (
                    f"bestvideo[height<={video_quality}]+bestaudio/"
                    f"best[height<={video_quality}]/best"
                )
        args += ["-f", fmt_selector, "--merge-output-format", video_format]

    if extra_args:
        args.extend(extra_args)

    args.append(url)
    return args


def execute_ytdlp_attempt(
    job_id: str, args: list[str]
) -> tuple[int, list[str], list[str], bool]:
    last_lines: list[str] = []
    saved_paths: list[str] = []

    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env.setdefault("XDG_CACHE_HOME", os.path.join(tempfile.gettempdir(), "ff_cache"))
    env.setdefault("DENO_DIR", os.path.join(tempfile.gettempdir(), "ff_deno_cache"))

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
            if fp and fp not in saved_paths:
                saved_paths.append(fp)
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
            if maybe_path and not saved_paths:
                saved_paths.append(maybe_path)
        elif "has already been downloaded" in line:
            m = re.search(r"\[download\]\s+(.+?)\s+has already been downloaded", line)
            if m:
                fp = m.group(1).strip()
                if fp and fp not in saved_paths:
                    saved_paths.append(fp)

        last_lines.append(line)
        if len(last_lines) > 20:
            last_lines.pop(0)

    code = proc.wait()
    with JOBS_LOCK:
        was_cancelled = JOBS.get(job_id, {}).get("status") == "cancelled"
        PROCS.pop(job_id, None)

    return code, last_lines, saved_paths, was_cancelled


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

    update_job(job_id, status="downloading", progress=2)

    # Attempt strategy: default first; on YouTube bot/403 errors, retry alternate player clients
    attempts: list[list[str] | None] = [None]
    if is_youtube_url(url) and not COOKIES_FILE:
        attempts.append(
            ["--extractor-args", "youtube:player_client=android_vr,tv_embedded,mweb"]
        )
        attempts.append(["--extractor-args", "youtube:player_client=ios,web_creator"])

    code = 1
    last_lines: list[str] = []
    saved_paths: list[str] = []

    try:
        for idx, extra_args in enumerate(attempts):
            args = build_ytdlp_args(
                cmd_base=cmd_base,
                url=url,
                save_dir=save_dir,
                mode=mode,
                audio_format=audio_format,
                audio_quality=audio_quality,
                video_quality=video_quality,
                video_format=video_format,
                allow_playlist=allow_playlist,
                extra_args=extra_args,
            )
            code, last_lines, saved_paths, was_cancelled = execute_ytdlp_attempt(job_id, args)
            if was_cancelled:
                return
            if code == 0:
                break

            joined_err = " ".join(last_lines).lower()
            should_retry = (
                idx + 1 < len(attempts)
                and (
                    "confirm you" in joined_err
                    or "not a bot" in joined_err
                    or "403" in joined_err
                    or "player response" in joined_err
                    or "sign in" in joined_err
                )
            )
            if not should_retry:
                break
            update_job(job_id, status="downloading", progress=4, speed="", eta="")

        if code != 0:
            sys.stdout.write(
                f"[helper] job {job_id} failed (code {code}): {' | '.join(last_lines[-5:])}\n"
            )
            sys.stdout.flush()
            joined_err = " ".join(last_lines)
            if "not a bot" in joined_err.lower() or "confirm you" in joined_err.lower():
                err_msg = (
                    "YT_BOT_BLOCKED: YouTube blocked this cloud server IP (bot verification). "
                    "Set YT_COOKIES_B64 in Render environment variables or use the Local Helper."
                )
            else:
                err_msg = " | ".join(last_lines[-3:]) or f"yt-dlp exited with code {code}"
            update_job(job_id, status="error", error=err_msg, speed="", eta="")
            return

        # Filter to files that actually exist on disk
        existing_files = [p for p in saved_paths if p and os.path.isfile(p)]
        if not existing_files and os.path.isdir(save_dir):
            # Fallback scan in cloud per-job folder
            if IS_CLOUD:
                existing_files = [
                    os.path.join(save_dir, fn)
                    for fn in sorted(os.listdir(save_dir))
                    if os.path.isfile(os.path.join(save_dir, fn))
                ]

        final_path: str | None = existing_files[-1] if existing_files else None

        # In Cloud Mode, if a playlist downloaded multiple tracks, bundle them into a single ZIP
        if IS_CLOUD and len(existing_files) > 1:
            update_job(job_id, status="processing", progress=97, speed="", eta="")
            zip_path = os.path.join(save_dir, f"playlist_{job_id}.zip")
            with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as zf:
                for fp in existing_files:
                    zf.write(fp, arcname=os.path.basename(fp))
            final_path = zip_path

        file_size = 0
        file_name = ""
        if final_path and os.path.isfile(final_path):
            file_size = os.path.getsize(final_path)
            file_name = os.path.basename(final_path)

        update_job(
            job_id,
            status="done",
            progress=100,
            speed="",
            eta="",
            savedPath="" if IS_CLOUD else (final_path or save_dir),
            _internalPath=final_path or "",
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
        try:
            self.send_response(code)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_HEAD(self):
        self.send_response(200)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.end_headers()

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
                    "ytdlp": CACHED_YTDLP_VERSION,
                    "ffmpeg": CACHED_FFMPEG_OK,
                    "jsRuntime": CACHED_JS_RUNTIME,
                    "cookiesConfigured": bool(COOKIES_FILE),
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
    init_tool_cache()
    if IS_CLOUD:
        threading.Thread(target=cleanup_loop, daemon=True).start()

    server = ThreadingHTTPServer((HOST, PORT), CompanionHandler)
    ytdlp_ver = CACHED_YTDLP_VERSION or "NOT INSTALLED"
    ffmpeg_ok = "OK" if CACHED_FFMPEG_OK else "MISSING"
    js_rt = CACHED_JS_RUNTIME or "NONE"
    mode_label = "CLOUD" if IS_CLOUD else "LOCAL"
    print("=" * 60)
    print(f"  Format Factory Web — Download Helper v{VERSION} ({mode_label})")
    print(f"  Listening on: http://{HOST}:{PORT}")
    print(f"  yt-dlp:       {ytdlp_ver}")
    print(f"  FFmpeg:       {ffmpeg_ok}")
    print(f"  JS Runtime:   {js_rt}")
    print(f"  Cookies:      {'CONFIGURED' if COOKIES_FILE else 'NONE'}")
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
