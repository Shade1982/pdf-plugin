import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = dirname(fileURLToPath(import.meta.url));
const pdfjsDir = resolve(root, 'node_modules/pdfjs-dist');

/** Copies pdf.js runtime assets (fonts, CMaps, wasm decoders, annotation icons) into dist. */
function copyPdfjsAssets(): Plugin {
  return {
    name: 'copy-pdfjs-assets',
    closeBundle() {
      const out = resolve(root, 'dist');
      const copies: Array<[string, string]> = [
        ['build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs'],
        ['standard_fonts', 'pdfjs/standard_fonts'],
        ['cmaps', 'pdfjs/cmaps'],
        ['wasm', 'pdfjs/wasm'],
        ['iccs', 'pdfjs/iccs'],
        ['web/images', 'pdfjs/images'],
      ];
      for (const [from, to] of copies) {
        const dest = resolve(out, to);
        if (!existsSync(dirname(dest))) mkdirSync(dirname(dest), { recursive: true });
        cpSync(resolve(pdfjsDir, from), dest, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  root,
  publicDir: 'public',
  plugins: [copyPdfjsAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
    minify: false,
    rolldownOptions: {
      input: {
        viewer: resolve(root, 'viewer.html'),
        popup: resolve(root, 'popup.html'),
        options: resolve(root, 'options.html'),
        background: resolve(root, 'src/background/background.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
