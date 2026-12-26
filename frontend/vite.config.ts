import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(
    mode,
    fileURLToPath(new URL('.', import.meta.url)),
    'VITE_',
  );

  return {
    plugins: [
      react(),
      {
        // Opens the connection to the API server while the page is still loading, so the first
        // request (checking whether you are signed in) does not wait for DNS and TLS.
        name: 'preconnect-api',
        transformIndexHtml(html) {
          const api = env.VITE_API_BASE_URL?.trim();
          if (mode !== 'production' || !api || !/^https?:\/\//.test(api)) return html;
          const origin = new URL(api).origin;
          return html.replace(
            '</title>',
            `</title>\n    <link rel="preconnect" href="${origin}" crossorigin="use-credentials" />\n    <link rel="dns-prefetch" href="${origin}" />`,
          );
        },
      },
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      proxy: env.VITE_API_BASE_URL
        ? {
            '/api': {
              target: env.VITE_API_BASE_URL,
              changeOrigin: true,
            },
          }
        : undefined,
    },
    optimizeDeps: {
      exclude: ['lucide-react'],
    },
  };
});
