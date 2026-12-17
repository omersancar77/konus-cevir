const sites = new Set([
  'x.com','www.x.com','twitter.com','www.twitter.com','mobile.twitter.com',
  'instagram.com','www.instagram.com'
]);
export const CAPTURE_KEY = 'yerelCapture';
export const TOKEN_KEY = 'yerelToken';
export const LOCAL_ENDPOINT = 'http://127.0.0.1:8766/translate';
export function supportedUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && sites.has(parsed.hostname) && !parsed.port && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
export function validToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{16,192}$/.test(token);
}
export function subtitle(text) {
  return typeof text === 'string' ? text.trim().slice(0, 500) : '';
}
