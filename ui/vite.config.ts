import { defineConfig } from 'vite'

// Assets are embedded into the binary and served over the custom `mtx://` scheme,
// so paths must stay relative and the bundle must not rely on a dev server.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      output: {
        // The editor is the only heavy dependency of the start path; keep it in one chunk
        // and everything lazily loaded (diagrams, math) out of the boot chunk.
        manualChunks: id => (id.includes('node_modules') ? 'editor' : undefined)
      }
    }
  }
  ,
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
