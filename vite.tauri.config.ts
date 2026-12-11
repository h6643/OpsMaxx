import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Tauri expects the built entry to be `index.html`. Our source entry is
// `index.tauri.html` so it does not collide with any tooling that looks for a
// root index.html. Rename it in the emitted bundle, and rewrite the asset
// paths accordingly (Vite emits absolute /assets paths, fine for Tauri).
const renameEntry: Plugin = {
  name: 'rename-tauri-entry',
  enforce: 'post',
  generateBundle(_options, bundle) {
    if (bundle['index.tauri.html']) {
      bundle['index.html'] = bundle['index.tauri.html']
      bundle['index.html'].fileName = 'index.html'
      delete bundle['index.tauri.html']
    }
  }
}

// Tauri shell: reuse the existing React renderer untouched. The Electron
// preload is replaced by src-tauri/bridge.js (a generic IPC Proxy).
export default defineConfig({
  root: '.',
  plugins: [
    react(),
    renameEntry,
    {
      name: 'tauri-root-entry',
      configureServer(server) {
        // Serve the Tauri entry at `/` too, so devUrl can be a plain origin.
        server.middlewares.use((req, _res, next) => {
          if (req.url === '/' || req.url === '/index.html') req.url = '/index.tauri.html'
          next()
        })
      }
    }
  ],
  server: {
    host: '127.0.0.1',
    port: 1431,
    strictPort: true,
    watch: {
      // Cargo holds locks on files under src-tauri/target while `tauri dev`
      // builds; on Windows an fs.watch on a locked .exe throws EBUSY and
      // crashes the dev server. Rust sources are not frontend input, so the
      // whole tree can be ignored.
      ignored: ['**/src-tauri/**']
    }
  },
  build: {
    outDir: 'dist-tauri',
    emptyOutDir: true,
    rollupOptions: {
      input: 'index.tauri.html'
    }
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production')
  }
})
