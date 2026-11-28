import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 画面に出す「公開した日時」（どの版が動いているか、見分けるため）
const BUILD_AT = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');

export default defineConfig({
  base: './',
  define: { __BUILD_AT__: JSON.stringify(BUILD_AT) },
  plugins: [react()],
});
