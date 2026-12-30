import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG_CORE_DIR = path.resolve(__dirname, 'node_modules/@ffmpeg/core/dist/esm');
const FFMPEG_ASSETS = ['ffmpeg-core.js', 'ffmpeg-core.wasm'] as const;

function selfHostFfmpegCorePlugin(): Plugin {
  return {
    name: 'self-host-ffmpeg-core',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url || '').split('?')[0];
        for (const fileName of FFMPEG_ASSETS) {
          if (reqPath === `/ffmpeg/${fileName}` || reqPath.endsWith(`/ffmpeg/${fileName}`)) {
            const fullPath = path.join(FFMPEG_CORE_DIR, fileName);
            if (fs.existsSync(fullPath)) {
              res.setHeader(
                'Content-Type',
                fileName.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8',
              );
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
              fs.createReadStream(fullPath).pipe(res);
              return;
            }
          }
        }
        next();
      });
    },
    closeBundle() {
      const outDir = path.resolve(__dirname, 'dist/ffmpeg');
      fs.mkdirSync(outDir, { recursive: true });
      for (const fileName of FFMPEG_ASSETS) {
        const src = path.join(FFMPEG_CORE_DIR, fileName);
        const dst = path.join(outDir, fileName);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dst);
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), selfHostFfmpegCorePlugin()],
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
});
