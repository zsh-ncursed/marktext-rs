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
        // and everything lazily loaded (diagrams, math, paste conversion) out of the
        // boot chunk. turndown is used only when HTML is pasted, so it gets its own
        // chunk instead of riding along with CodeMirror.
        manualChunks: id => {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('turndown')) return 'paste'
          // Mermaid (§4.1.3) — только при первом fence `mermaid`.
          if (id.includes('mermaid')) return 'diagrams'
          // KaTeX (§4.1.3) грузится только при первой найденной формуле.
          if (id.includes('katex')) return 'math'
          return 'editor'
        }
      }
    }
  }
  ,
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
