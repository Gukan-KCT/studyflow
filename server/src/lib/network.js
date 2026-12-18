import { networkInterfaces } from 'node:os';

const VIRTUAL_INTERFACE_RE = /virtual|vbox|vmware|hyper-v|vethernet|wsl|docker|br-|veth|tun|tap|loopback/i;
const PREFERRED_INTERFACE_RE = /wi-?fi|wlan|ethernet|en\d|eth\d/i;

function normalizeHostname(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
}

function parseHttpUrl(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Checks whether a hostname refers to the local loopback interface. */
export function isLoopbackHost(hostname) {
  const host = normalizeHostname(hostname);
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('127.')
  );
}

/** Checks whether an IPv4 address falls inside RFC1918 private LAN ranges. */
export function isPrivateIpv4(address) {
  const parts = String(address || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Lists all non-internal IPv4 addresses detected on the host. */
export function getLanIpAddresses(interfaces = networkInterfaces()) {
  const results = [];
  for (const [name, entries] of Object.entries(interfaces || {})) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      if (!entry.address || entry.address.startsWith('169.254.')) continue;
      results.push({ name, address: entry.address });
    }
  }
  return results;
}

function scoreInterfaceCandidate({ name, address }) {
  let score = 0;
  if (isPrivateIpv4(address)) score += 30;
  if (address.startsWith('192.168.')) score += 5;
  if (!address.endsWith('.1')) score += 20;
  if (VIRTUAL_INTERFACE_RE.test(name)) {
    score -= 40;
  } else if (PREFERRED_INTERFACE_RE.test(name)) {
    score += /wi-?fi|wlan/i.test(name) ? 40 : 35;
  }
  return score;
}

/**
 * Picks the primary LAN IPv4 address for sharing links across devices on the
 * same local network. Honors `LAN_IP` when explicitly configured.
 */
export function getPrimaryLanIp(interfaces = networkInterfaces()) {
  const override = process.env.LAN_IP?.trim();
  if (override) return override;

  const candidates = getLanIpAddresses(interfaces);
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => scoreInterfaceCandidate(b) - scoreInterfaceCandidate(a));
  return candidates[0].address;
}

/** Checks whether an origin belongs to localhost or a private LAN host. */
export function isPrivateNetworkOrigin(origin, interfaces = networkInterfaces()) {
  const url = parseHttpUrl(origin);
  if (!url) return false;
  const host = normalizeHostname(url.hostname);
  if (isLoopbackHost(host) || isPrivateIpv4(host) || host.endsWith('.local')) {
    return true;
  }
  return getLanIpAddresses(interfaces).some((item) => item.address === host);
}

function firstHeaderValue(header) {
  if (!header) return '';
  const raw = Array.isArray(header) ? header[0] : String(header);
  return raw.split(',')[0].trim();
}

/** Extracts the browser-facing origin from forwarded/CORS headers when available. */
export function extractRequestOrigin(req) {
  if (!req?.headers) return null;

  const xfHost = firstHeaderValue(req.headers['x-forwarded-host']);
  if (xfHost) {
    const xfProto = firstHeaderValue(req.headers['x-forwarded-proto']) || req.protocol || 'http';
    const proto = xfProto === 'https' ? 'https' : 'http';
    const xfPort = firstHeaderValue(req.headers['x-forwarded-port']);
    const hasPort = xfHost.startsWith('[') ? /\]:\d+$/.test(xfHost) : /:\d+$/.test(xfHost);
    const defaultPort = proto === 'https' ? '443' : '80';
    const hostWithPort = !hasPort && xfPort && xfPort !== defaultPort ? `${xfHost}:${xfPort}` : xfHost;
    const forwarded = parseHttpUrl(`${proto}://${hostWithPort}`);
    if (forwarded) return forwarded.origin;
  }

  const originUrl = parseHttpUrl(firstHeaderValue(req.headers.origin));
  if (originUrl) return originUrl.origin;

  const refererUrl = parseHttpUrl(firstHeaderValue(req.headers.referer));
  if (refererUrl) return refererUrl.origin;

  return null;
}

/**
 * Resolves the base URL for shareable quiz links.
 * - Explicit non-loopback `APP_URL` (e.g. production domain or tunnel) always wins.
 * - When `APP_URL` points to localhost/loopback, prefers a non-loopback browser
 *   request origin (e.g. LAN IP or tunnel via Vite proxy) and otherwise substitutes
 *   the host's primary LAN IPv4 address outside test runs.
 */
export function resolveShareBaseUrl({ req, configuredAppUrl, isTest = false, interfaces } = {}) {
  const configured = (configuredAppUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const configuredUrl = parseHttpUrl(configured);
  if (!configuredUrl || !isLoopbackHost(configuredUrl.hostname)) {
    return configured;
  }

  const reqOrigin = extractRequestOrigin(req);
  const reqOriginUrl = parseHttpUrl(reqOrigin);
  if (reqOriginUrl && !isLoopbackHost(reqOriginUrl.hostname)) {
    return reqOriginUrl.origin;
  }

  if (!isTest && process.env.VERCEL !== '1') {
    const lanIp = getPrimaryLanIp(interfaces);
    if (lanIp) {
      const lanUrl = new URL(configuredUrl.toString());
      lanUrl.hostname = lanIp;
      return lanUrl.origin;
    }
  }

  return configured;
}
//
