import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // "static" instead of the default "assets" so built files never collide with the /assets page route
  build: { assetsDir: 'static' },
});
