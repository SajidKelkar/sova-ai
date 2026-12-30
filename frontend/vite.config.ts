import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { fileURLToPath, URL } from 'node:url';

/**
 * Content Security Policy for the built site: the browser may only run scripts, load images and
 * connect to the places listed here. Even if some text slipped past every other check, it could
 * not load a script from elsewhere or send data to another site.
 * The small inline theme script in index.html is allowed by its exact hash, computed here at build
 * time, so editing it can never silently break or weaken the policy.
 * Only for builds: the dev server injects its own inline scripts.
 */
// The address error reports go to, from the Sentry key (only when error monitoring is set up).
function sentryOrigin(dsn: string | undefined): string {
  try {
    const url = dsn ? new URL(dsn) : null;
    return url?.protocol === 'https:' ? url.origin : '';
  } catch {
    return '';
  }
}

function contentSecurityPolicy(apiBaseUrl: string | undefined, sentryDsn?: string): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
        // Browsers turn \r\n into \n while reading the page, before they compute the hash, so the
        // same is done here (files checked out on Windows have \r\n line endings).
        ([, code]) => `'sha256-${createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64')}'`,
      );
      const api = apiBaseUrl && /^https?:\/\//.test(apiBaseUrl) ? new URL(apiBaseUrl).origin : '';
      const google = 'https://accounts.google.com/gsi/';
      const policy = [
        "default-src 'self'",
        `script-src 'self' ${hashes.join(' ')} ${google}client`,
        // React sets style attributes; Google's button brings its own stylesheet.
        `style-src 'self' 'unsafe-inline' ${google}style`,
        // Profile pictures of Google accounts; data: for small inline images.
        "img-src 'self' data: https://*.googleusercontent.com",
        "font-src 'self' data:",
        `connect-src 'self' ${api} ${google} ${sentryOrigin(sentryDsn)}`,
        `frame-src ${google}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ]
        .map((part) => part.replace(/\s+/g, ' ').trim())
        .join('; ');
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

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
      contentSecurityPolicy(env.VITE_API_BASE_URL?.trim(), env.VITE_SENTRY_DSN?.trim()),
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
