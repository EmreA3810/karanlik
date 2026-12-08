import {defineConfig} from 'vite';

export default defineConfig({
  server: {
    // AI Studio sets DISABLE_HMR=true while its agent edits files.
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: process.env.DISABLE_HMR === 'true' ? null : {},
  },
});
