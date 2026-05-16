import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/** Directory containing `vite.config.js` — use for loadEnv so `npm run dev` works from repo root. */
const configRoot = path.dirname(fileURLToPath(import.meta.url));

/**
 * Local PHP dev server (`npm run php:serve:8080` / `dev:with-php`) uses document root `web/backend/`, port 8788.
 * Contact routes must not fall back to a remote `DEV_API_PROXY_TARGET` (401/HTML) — default `DEV_CONTACT_PROXY_TARGET` is loopback.
 */
const DEFAULT_CONTACT_DEV_SERVER = 'http://127.0.0.1:8788';

/** Block production builds from baking in a loopback API origin (common .env mistake). */
function assertProductionApiBaseUrl(raw, allowLocalApi) {
  const configured = (raw || '').trim();
  if (!configured) {
    throw new Error(
      'Production build: set VITE_API_BASE_URL in .env.production to your live site origin (e.g. https://www.example.com).'
    );
  }
  let host;
  try {
    host = new URL(configured).hostname.toLowerCase();
  } catch {
    throw new Error(
      `Production build: VITE_API_BASE_URL must be a full URL (got "${configured.slice(0, 80)}").`
    );
  }
  const allowLocal = (allowLocalApi || '').trim() === '1';
  if (
    (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '0.0.0.0') &&
    !allowLocal
  ) {
    throw new Error(
      'Production build: VITE_API_BASE_URL must be your deployed live origin, not localhost/127.0.0.1. Fix .env.production or remove a bad override in .env. For Laragon-only test builds, set VITE_ALLOW_LOCAL_API=1 in .env.production.'
    );
  }
}

/** Dev-server only: strip backend CORS headers, fix cookies, fix redirects. */
function attachProxyDevFixes(target) {
  const backendOrigin = new URL(target).origin;

  return (proxy) => {
    proxy.on('error', (err, _req, res) => {
      // eslint-disable-next-line no-console
      console.error('[vite] proxy error →', target, err?.code || err?.message || err);
      if (!res || typeof res.writeHead !== 'function') return;
      if (res.writableEnded || res.headersSent) return;
      const detail = String(err?.code || err?.message || err || 'unknown');
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(
        JSON.stringify({
          success: false,
          message: `Dev proxy could not reach ${target} (${detail}). Start PHP: "npm run dev:with-php" or "npm run php:serve:8080" (serves repo ../backend on port 8788).`,
        })
      );
    });

    proxy.on('proxyRes', (proxyRes) => {
      const loc = proxyRes.headers['location'];
      if (loc) {
        const locStr = Array.isArray(loc) ? loc[0] : loc;
        try {
          const next = new URL(locStr, target);
          if (next.origin === backendOrigin) {
            proxyRes.headers['location'] = `${next.pathname}${next.search}${next.hash}`;
          }
        } catch {
          /* ignore */
        }
      }

      delete proxyRes.headers['access-control-allow-origin'];
      delete proxyRes.headers['access-control-allow-credentials'];
      delete proxyRes.headers['access-control-expose-headers'];
      delete proxyRes.headers['access-control-allow-methods'];
      delete proxyRes.headers['access-control-allow-headers'];

      // Proxied 401 + WWW-Authenticate makes Chrome show "Sign in" for localhost — not MySQL.
      // Strip so dev surfaces JSON/401 instead of a bogus http-basic prompt on the Vite origin.
      delete proxyRes.headers['www-authenticate'];
      delete proxyRes.headers['WWW-Authenticate'];

      const cookies = proxyRes.headers['set-cookie'];
      if (!cookies) return;
      const list = Array.isArray(cookies) ? cookies : [cookies];
      proxyRes.headers['set-cookie'] = list.map((c) =>
        c
          .replace(/;\s*Domain=[^;]*/gi, '')
          .replace(/;\s*Secure/gi, '')
          .replace(/SameSite=None/gi, 'SameSite=Lax')
      );
    });
  };
}

function isAbsoluteHttpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Same scheme+host+port (e.g. both point at the live site). */
function sameHttpOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function buildPhpProxy(mainTarget, contactTarget, contactPathPrefix) {
  const main = mainTarget.replace(/\/$/, '');
  const trimmedContact = String(contactTarget ?? '').trim().replace(/\/$/, '');
  const contact =
    trimmedContact !== '' ? trimmedContact : DEFAULT_CONTACT_DEV_SERVER;

  /** e.g. `webfiles` → forward `/contact.php` to `/webfiles/contact.php` (Apache docroot). */
  const prefix = (contactPathPrefix || '').trim().replace(/^\/+|\/+$/g, '');
  const contactRewrite =
    prefix === ''
      ? null
      : (path) => {
          const p = path.startsWith('/') ? path : `/${path}`;
          return `/${prefix}${p}`;
        };

  const phpFiles = [
    'contact.php',
    'contact_dev_ok.php',
    'contact_health.php',
    'login.php',
    'logout.php',
    'session-check.php',
    'api.php',
    'delete_app.php',
    'del_btn.php',
    'job.php',
    'application.php',
    'select.php',
    'upload_cv.php',
    'pastApp.php',
  ];

  return Object.fromEntries(
    phpFiles.map((file) => {
      const target =
        file === 'contact.php' ||
        file === 'contact_dev_ok.php' ||
        file === 'contact_health.php'
          ? contact
          : main;
      const opts = {
        target,
        changeOrigin: true,
        // Dev-only: Node may not trust the host cert chain (e.g. missing intermediate,
        // corporate proxy). `secure: true` causes "unable to verify the first certificate"
        // and the browser sees HTTP 500 from the proxy. Production builds do not use this.
        secure: false,
        configure: (proxy) => {
          attachProxyDevFixes(target)(proxy);
        },
      };
      if (
        (file === 'contact.php' || file === 'contact_dev_ok.php' || file === 'contact_health.php') &&
        contactRewrite
      ) {
        opts.rewrite = contactRewrite;
      }
      return [`/${file}`, opts];
    })
  );
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, command, isPreview }) => {
  const env = loadEnv(mode, configRoot, '');

  if (command === 'build' && mode === 'production') {
    assertProductionApiBaseUrl(env.VITE_API_BASE_URL, env.VITE_ALLOW_LOCAL_API);
  }
  // Most PHP routes proxy to `DEV_API_PROXY_TARGET`. `contact.php` often 404s on production
  // until deployed — use `DEV_CONTACT_PROXY_TARGET` for local PHP (`npm run php:serve`).
  const target = (env.DEV_API_PROXY_TARGET || 'https://www.klashpvt.com').replace(
    /\/$/,
    ''
  );
  /** `vite dev` passes `isPreview` false/undefined; `vite preview` uses `isPreview === true`. */
  const isServe = command === 'serve';
  const isPreviewMode = isPreview === true;
  const isViteDev = isServe && !isPreviewMode;

  let contactOnly = (env.DEV_CONTACT_PROXY_TARGET || '').trim().replace(/\/$/, '');
  if (contactOnly && !isAbsoluteHttpUrl(contactOnly)) {
    // eslint-disable-next-line no-console
    console.warn(`[vite] DEV_CONTACT_PROXY_TARGET is not a valid http(s) URL (got "${contactOnly}"). Ignoring.`);
    contactOnly = '';
  }
  /** POST /contact.php to the same host as DEV_API_PROXY_TARGET often returns 401 + HTML (auth/WAF). */
  if (contactOnly && sameHttpOrigin(contactOnly, target)) {
    try {
      if (new URL(target).protocol === 'https:') {
        // eslint-disable-next-line no-console
        console.warn(
          `[vite] DEV_CONTACT_PROXY_TARGET matches the HTTPS API origin; contact POSTs would get 401/HTML. Forcing contact proxy to ${DEFAULT_CONTACT_DEV_SERVER} — run \`npm run php:serve:8080\` in another terminal.`
        );
        contactOnly = '';
      }
    } catch {
      /* ignore */
    }
  }
  /** When unset, contact must not fall through to DEV_API_PROXY_TARGET (live site often 404s for contact.php). */
  if (isServe && !contactOnly) {
    contactOnly = DEFAULT_CONTACT_DEV_SERVER;
  }
  const contactPathPrefix = (env.DEV_CONTACT_PROXY_PATH_PREFIX || '').trim();

  const phpProxy = isServe ? buildPhpProxy(target, contactOnly, contactPathPrefix) : undefined;

  if (phpProxy && contactOnly) {
    // eslint-disable-next-line no-console
    console.log(
      `[vite] proxy /contact.php → ${contactOnly}${contactPathPrefix ? ` (path prefix: /${contactPathPrefix})` : ''}${isPreviewMode ? ' (preview)' : ''}`
    );
    if (
      contactPathPrefix &&
      /127\.0\.0\.1|localhost/i.test(new URL(contactOnly).hostname)
    ) {
      // eslint-disable-next-line no-console
      console.warn(
        `[vite] DEV_CONTACT_PROXY_PATH_PREFIX is set while the contact target is loopback. For PHP built-in (docroot = backend/), leave DEV_CONTACT_PROXY_PATH_PREFIX empty or /contact.php may 404.`
      );
    }
  }

  return {
    plugins: [react()],
    server: {
      host: true,
      ...(isViteDev && phpProxy ? { proxy: phpProxy } : {}),
    },
    preview: {
      host: true,
      ...(isPreviewMode && phpProxy ? { proxy: phpProxy } : {}),
    },
    base: '/',
  };
});
