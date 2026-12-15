import { defineConfig } from 'vite';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
const __dirname = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  root: '.',
  resolve: { alias: {
    '@': resolve(__dirname, 'src'), '@app': resolve(__dirname, 'src/app'),
    '@core': resolve(__dirname, 'src/core'), '@layout': resolve(__dirname, 'src/layout'),
    '@modules': resolve(__dirname, 'src/modules'), '@components': resolve(__dirname, 'src/components'),
    '@services': resolve(__dirname, 'src/services'), '@utils': resolve(__dirname, 'src/utils'),
    '@styles': resolve(__dirname, 'src/styles')
  }},
  server: { port: 3000, open: true }
});