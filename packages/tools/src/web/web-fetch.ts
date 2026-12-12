import * as dns from 'dns';
import * as net from 'net';
import { z } from 'zod';
import { ToolResult } from '@yukt/shared';
import { Tool, ToolContext } from '../types.js';

export const WebFetchInput = z.object({
  url: z.string().url('Must be a valid http or https URL'),
  timeoutMs: z.number().int().positive().max(60000).optional().default(15000),
  maxBytes: z.number().int().positive().max(2 * 1024 * 1024).optional().default(256 * 1024),
});

export interface DnsAddressRecord {
  address: string;
  family: number;
}

export interface WebFetchDeps {
  lookupFn?: (hostname: string) => Promise<DnsAddressRecord[]>;
  fetchFn?: typeof fetch;
}

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

const ALLOWED_CONTENT_TYPES = new Set([
  'text/plain',
  'text/html',
  'text/markdown',
  'text/csv',
  'text/xml',
  'application/json',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/x-yaml',
  'application/yaml',
]);

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) return undefined;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return undefined;
    const n = Number(part);
    if (n < 0 || n > 255) return undefined;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function inCidr4(ipNum: number, base: string, prefixLen: number): boolean {
  const baseNum = ipv4ToInt(base);
  if (baseNum === undefined) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (baseNum & mask);
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const num = ipv4ToInt(ip);
  if (num === undefined) return true;
  return (
    inCidr4(num, '0.0.0.0', 8) ||       // "This" network
    inCidr4(num, '10.0.0.0', 8) ||      // RFC 1918 private
    inCidr4(num, '100.64.0.0', 10) ||   // Carrier-grade NAT
    inCidr4(num, '127.0.0.0', 8) ||     // Loopback
    inCidr4(num, '169.254.0.0', 16) ||  // Link-local & cloud metadata
    inCidr4(num, '172.16.0.0', 12) ||   // RFC 1918 private
    inCidr4(num, '192.0.0.0', 24) ||    // IETF protocol assignments
    inCidr4(num, '192.0.2.0', 24) ||    // TEST-NET-1
    inCidr4(num, '192.88.99.0', 24) ||  // 6to4 relay anycast
    inCidr4(num, '192.168.0.0', 16) ||  // RFC 1918 private
    inCidr4(num, '198.18.0.0', 15) ||   // Benchmarking
    inCidr4(num, '198.51.100.0', 24) || // TEST-NET-2
    inCidr4(num, '203.0.113.0', 24) ||  // TEST-NET-3
    inCidr4(num, '224.0.0.0', 4) ||     // Multicast
    inCidr4(num, '240.0.0.0', 4)        // Reserved & broadcast
  );
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipVersion === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;

    // Handle IPv4-mapped IPv6 ::ffff:a.b.c.d
    const v4MappedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
    if (v4MappedMatch && v4MappedMatch[1]) {
      return isPrivateOrReservedIpv4(v4MappedMatch[1]);
    }

    // Handle ::ffff:xxxx:yyyy (compressed hex form of IPv4-mapped)
    const v4HexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(lower);
    if (v4HexMatch && v4HexMatch[1] && v4HexMatch[2]) {
      const hi = Number.parseInt(v4HexMatch[1], 16);
      const lo = Number.parseInt(v4HexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(dotted);
    }

    // Expand leading hextet
    const firstHextetStr = lower.split(':')[0] || '0';
    const firstHextet = Number.parseInt(firstHextetStr, 16);
    if (Number.isNaN(firstHextet)) return true;

    // fc00::/7 (Unique Local Addresses: fc00..fdff)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (Site-local deprecated)
    if ((firstHextet & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((firstHextet & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 (Documentation)
    if (lower.startsWith('2001:db8:') || lower.startsWith('2001:0db8:')) return true;

    return false;
  }

  return true;
}

async function defaultLookup(hostname: string): Promise<DnsAddressRecord[]> {
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
}

export async function validateSafePublicUrl(
  rawUrl: string,
  deps?: WebFetchDeps,
): Promise<{ url: URL; resolvedIps: string[] }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new Error(`Blocked URL scheme "${parsed.protocol}": only http and https are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Blocked URL containing embedded userinfo credentials.');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new Error('URL hostname is missing.');
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error(`Blocked internal/localhost hostname "${hostname}" (SSRF protection).`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private or reserved IP address "${hostname}" (SSRF protection).`);
    }
    return { url: parsed, resolvedIps: [hostname] };
  }

  const lookup = deps?.lookupFn ?? defaultLookup;
  let records: DnsAddressRecord[];
  try {
    records = await lookup(hostname);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`DNS resolution failed for "${hostname}": ${msg}`, { cause: err });
  }

  if (!records || records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for "${hostname}".`);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(
        `Blocked hostname "${hostname}" resolving to private/reserved IP "${rec.address}" (SSRF protection).`,
      );
    }
  }

  return {
    url: parsed,
    resolvedIps: records.map((r) => r.address),
  };
}

export function isAllowedContentType(headerValue: string | null): { allowed: boolean; mime: string } {
  if (!headerValue) {
    return { allowed: true, mime: 'text/plain' };
  }
  const mime = headerValue.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return { allowed: true, mime: 'text/plain' };
  if (mime.startsWith('text/')) return { allowed: true, mime };
  if (ALLOWED_CONTENT_TYPES.has(mime)) return { allowed: true, mime };
  if (/^application\/[a-z0-9.+-]+\+(?:json|xml)$/.test(mime)) return { allowed: true, mime };
  return { allowed: false, mime };
}

export function htmlToReadableText(html: string): string {
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '\n')
    .replace(/<!--[\s\S]*?-->/g, '');

  text = text
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|header|footer|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, '');

  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });

  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Response content-length (${declared} bytes) exceeds limit (${maxBytes} bytes).`);
    }
  }

  if (!response.body) {
    const raw = await response.text();
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      throw new Error(`Response body exceeds size limit of ${maxBytes} bytes.`);
    }
    return raw;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`Response body exceeds size limit of ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }

  const combined = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return combined.toString('utf8');
}

export function createWebFetchTool(deps: WebFetchDeps = {}): Tool {
  return {
    name: 'web_fetch',
    description: 'Fetch text/HTML/JSON content from a public HTTP(S) URL with SSRF and size protections.',
    inputSchema: WebFetchInput,
    policy: {
      riskLevel: 'medium',
      requiresApproval: true,
      filesystemAccess: false,
      networkAccess: true,
      destructive: false,
      timeoutMs: 15000,
      maxOutputBytes: 256 * 1024,
    },
    async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
      const startTime = Date.now();
      const { url: initialUrl, timeoutMs, maxBytes } = WebFetchInput.parse(input);

      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
      const onCallerAbort = () => timeoutController.abort();
      context.signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const fetchImpl = deps.fetchFn ?? globalThis.fetch;
        const maxRedirects = 5;
        let currentUrl = initialUrl;

        for (let hop = 0; hop <= maxRedirects; hop++) {
          const validated = await validateSafePublicUrl(currentUrl, deps);
          const response = await fetchImpl(validated.url.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: timeoutController.signal,
            headers: {
              Accept: 'text/html,text/plain,application/json,text/markdown;q=0.9,*/*;q=0.1',
              'User-Agent': 'Yukt-CLI/0.1',
            },
          });

          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location');
            if (!location) {
              return {
                success: false,
                output: '',
                error: `HTTP ${response.status} redirect missing Location header.`,
                durationMs: Date.now() - startTime,
              };
            }
            if (hop >= maxRedirects) {
              return {
                success: false,
                output: '',
                error: `Exceeded maximum redirects (${maxRedirects}).`,
                durationMs: Date.now() - startTime,
              };
            }
            currentUrl = new URL(location, validated.url).toString();
            continue;
          }

          if (!response.ok) {
            return {
              success: false,
              output: '',
              error: `HTTP error ${response.status}: ${response.statusText || 'Request failed'}`,
              durationMs: Date.now() - startTime,
            };
          }

          const ctCheck = isAllowedContentType(response.headers.get('content-type'));
          if (!ctCheck.allowed) {
            return {
              success: false,
              output: '',
              error: `Disallowed content-type "${ctCheck.mime}" (only text, HTML, JSON, XML, YAML allowed).`,
              durationMs: Date.now() - startTime,
            };
          }

          const rawBody = await readResponseWithLimit(response, maxBytes);
          const formatted =
            ctCheck.mime === 'text/html' || ctCheck.mime === 'application/xhtml+xml'
              ? htmlToReadableText(rawBody)
              : rawBody;

          return {
            success: true,
            output: `URL: ${validated.url.toString()}\nContent-Type: ${ctCheck.mime}\n\n${formatted}`,
            durationMs: Date.now() - startTime,
            metadata: {
              finalUrl: validated.url.toString(),
              contentType: ctCheck.mime,
              untrusted: true,
              source: 'web_fetch',
            },
          };
        }

        return {
          success: false,
          output: '',
          error: 'Failed to complete fetch within redirect limit.',
          durationMs: Date.now() - startTime,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          output: '',
          error: `web_fetch failed: ${msg}`,
          durationMs: Date.now() - startTime,
        };
      } finally {
        clearTimeout(timer);
        context.signal?.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

export const webFetchTool: Tool = createWebFetchTool();
