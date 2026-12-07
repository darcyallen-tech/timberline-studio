import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';
import pkg from './package.json';

// Build stamp shown in the status bar (Mountain Time, changes every build).
const BUILD_TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Edmonton', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date()).replace(',', '');

// Current exporter versions, read from the exporters themselves at build time (single source of truth for the
// checks-bar exporter chip). Key = exporter name as written in manifest.exporter. 0.1.70: a letter suffix (v2.8.8f) is
// part of the version; the old [\d.]+ pattern failed on it, so tree_exporter was "" and every tree showed "old exporter".
const exporterVersion = (file: string, re: RegExp): string => {
  try {
    return re.exec(fs.readFileSync(path.resolve(__dirname, 'tree_exporter', file), 'utf8'))?.[1] ?? '';
  } catch {
    return '';
  }
};
const EXPORTER_CURRENT: Record<string, string> = {
  tree_exporter: exporterVersion('export_tree.py', /^VERSION\s*=\s*"tree_exporter v([\d.]+[a-z]*)"/m),
  export_bush: exporterVersion('export_bush.py', /^EXPORTER\s*=\s*"export_bush v([\d.]+[a-z]*)"/m),
};

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(BUILD_TIME),
    __EXPORTER_CURRENT__: JSON.stringify(EXPORTER_CURRENT),
    __EXE_NAME__: JSON.stringify(`TimberlineStudio-${pkg.version}-portable.exe`),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
