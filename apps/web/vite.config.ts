import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The content security policy only allows files from this origin, so nothing is inlined.
  build: { assetsInlineLimit: 0, target: 'es2023' },
});
