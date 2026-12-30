# Format Factory Web Studio

ממיר פורמטים של אודיו, חילוץ אודיו מווידאו, חיתוך אודיו (רינגטונים) ואיחוד קבצים — רץ **100% בדפדפן** על GitHub Pages באמצעות **FFmpeg WebAssembly**, ללא התקנות וללא העלאת קבצים לשום שרת.

🔗 **Live App:** https://kobihemed.github.io/Format-factory/

## Features
- **Audio Converter & Video-to-Audio Extractor:** Convert between `MP3`, `WAV`, `M4A (AAC)`, `FLAC`, `OGG`, `OPUS`, `AIFF`, `AC3`, `WMA`, and extract audio directly from `MP4`, `MKV`, `WEBM`, `MOV`, `AVI`.
- **Image & Apple HEIC/HEIF Converter:** 100% client-side decoding of iPhone/iPad/Mac `.HEIC` / `.HEIF` photos (via `heic-to` WASM) and all standard image formats into `JPG`, `PNG`, `WEBP`, `AVIF`, `BMP`, and `ICO` — with batch thumbnails, resize, rotate/flip, ZIP download, and direct folder saving.
- **Batch Queue + ZIP Download:** Convert multiple files sequentially with per-file progress, inline playback preview, single download, or one-click **Download All as ZIP**.
- **Audio Cutter / Ringtone Maker:** Interactive Canvas waveform trimmer, start/end handles, selection preview, Fade In / Fade Out, and quick presets.
- **Audio Joiner / Merger:** Drag-and-drop reordering, seamless join, silence gap, or smooth crossfade — automatically normalizes mixed formats and sample rates.
- **URL / YouTube Batch Downloader:** Paste multiple video/audio URLs (one per line) for concurrent downloading of Audio or Video, with direct folder selection (`showDirectoryPicker` in Chrome/Edge or native Windows folder picker via the included local `yt-dlp` companion helper in `companion/`).
- **Bilingual RTL/LTR:** Instant Hebrew (`עברית`) ↔ English (`EN`) toggle.
- **5 Built-in Skins:** Modern Daylight, Warm Studio, Mint Breeze, Classic Factory, and Balanced Dusk.
- **100% Client-Side Privacy:** Powered by single-threaded `@ffmpeg/core` (compatible with GitHub Pages without COOP/COEP headers).

## Development
```bash
npm install
npm run dev
npm run build
```
