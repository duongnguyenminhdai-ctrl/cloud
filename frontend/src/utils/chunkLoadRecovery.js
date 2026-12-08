export const SESSION_REVOCATION_CODES = new Set([
  'ACCOUNT_DELETED',
  'ACCOUNT_LOCKED',
  'ACCOUNT_NOT_FOUND',
  'SESSION_REVOKED',
]);

export const PUBLIC_AUTH_ENDPOINT_REGEX =
  /\/auth\/(login|register|forgot-password|reset-password|send-otp|verify-otp|otp\/(send|verify)|google(\/(exchange|credential))?|firebase-phone|phone\/(check-available|config-status))(\/|\?|$)|\/auth\/admin\/login(\?|$)/i;

export function isPublicAuthEndpoint(url = '') {
  return PUBLIC_AUTH_ENDPOINT_REGEX.test(String(url || ''));
}

export function shouldForceLogoutOnVerifyError({ status, code } = {}) {
  if (status === 401) return true;
  if (status === 403 && code && SESSION_REVOCATION_CODES.has(code)) return true;
  return false;
}

export function isChunkLoadError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const message = String(err.message || err || '');
  if (name === 'ChunkLoadError') return true;
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|Unable to preload CSS/i.test(
    message
  );
}

export function attemptChunkReloadOnce({
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  pathname = typeof window !== 'undefined' ? window.location.pathname : '/',
  now = Date.now(),
  reload = typeof window !== 'undefined' ? () => window.location.reload() : null,
  cooldownMs = 15000,
} = {}) {
  if (!storage || typeof reload !== 'function') return false;
  const key = `foodfast_chunk_reload:${pathname || '/'}`;
  try {
    const prevRaw = storage.getItem(key);
    const prevTs = prevRaw ? Number(prevRaw) : 0;
    if (Number.isFinite(prevTs) && prevTs > 0 && now - prevTs < cooldownMs) {
      return false;
    }
    storage.setItem(key, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

let vitePreloadListenerInstalled = false;

export function installVitePreloadErrorHandler() {
  if (typeof window === 'undefined' || vitePreloadListenerInstalled) return;
  vitePreloadListenerInstalled = true;
  window.addEventListener('vite:preloadError', (event) => {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    attemptChunkReloadOnce();
  });
}
