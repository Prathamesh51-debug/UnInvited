import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import wasmImport from 'vite-plugin-wasm';

// Under NodeNext the CJS default import is typed as the module namespace; at runtime it is the function.
const wasm = wasmImport as unknown as typeof wasmImport.default;

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  plugins: [wasm()],
  build: {
    target: 'es2022',
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
  },
});
