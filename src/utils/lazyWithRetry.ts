import React from 'react';

const RELOAD_GUARD_KEY = 'cv_chunk_reload_ts';
const RELOAD_COOLDOWN_MS = 15_000;

export function isDynamicImportError(error: unknown): boolean {
  const msg = String((error as any)?.message || error || '').toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('loading chunk') ||
    msg.includes('chunkloaderror')
  );
}

/**
 * Wraps React.lazy() with short transient retries and a single guarded reload
 * when a server restart or deployment invalidates cached module URLs.
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  retries = 2
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err) || attempt === retries) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }

    if (typeof window !== 'undefined' && isDynamicImportError(lastError)) {
      try {
        const lastReload = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
        if (Date.now() - lastReload > RELOAD_COOLDOWN_MS) {
          sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
          window.location.reload();
          // Keep Suspense pending while browser reloads cleanly
          return await new Promise<{ default: T }>(() => {});
        }
      } catch {
        // Ignore sessionStorage restrictions and fall through to ErrorBoundary
      }
    }

    throw lastError;
  });
}
