import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";

export class BlockedDestinationError extends Error {}

/** Only globally routable unicast addresses. Covers loopback, RFC 1918, link-local and metadata IPs. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  // process() unwraps IPv4-mapped IPv6 such as ::ffff:127.0.0.1.
  const parsed = ipaddr.process(address);
  // Only 2000::/3 is global IPv6. This also refuses old IPv4-compatible forms such as ::7f00:1.
  return parsed.range() === "unicast" && (parsed instanceof ipaddr.IPv4 || (parsed.parts[0]! & 0xe000) === 0x2000);
}

const stripBrackets = (host: string) => host.replace(/^\[|\]$/g, "");

export function assertSafeUrl(value: string, allowPrivate: boolean): URL {
  if (!URL.canParse(value)) throw new BlockedDestinationError("Destination is not a valid URL");
  const url = new URL(value);
  if (url.username || url.password) throw new BlockedDestinationError("Destination must not contain credentials");
  if (allowPrivate && url.protocol === "http:") return url;
  if (url.protocol !== "https:") throw new BlockedDestinationError("Destination must use https");
  if (allowPrivate) return url;
  if (url.port && url.port !== "443" && url.port !== "8443") throw new BlockedDestinationError("Destination port must be 443 or 8443");
  const host = stripBrackets(url.hostname);
  if (ipaddr.isValid(host) && !isPublicAddress(host)) throw new BlockedDestinationError("Destination resolves to a private or reserved address");
  if (/(^|\.)(localhost|local|internal|home\.arpa)\.?$/i.test(host)) throw new BlockedDestinationError("Destination is an internal hostname");
  return url;
}

/**
 * Checks every resolved address and hands the socket the same answer it checked,
 * so a second DNS lookup cannot rebind to an internal address.
 */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const first = addresses[0];
    if (!first || addresses.some(({ address }) => !isPublicAddress(address))) {
      return callback(new BlockedDestinationError("Destination resolves to a private or reserved address"), "", 0);
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

/** Resolves a hostname now so a bad destination is rejected when it is configured. */
export async function assertPublicDestination(value: string, allowPrivate: boolean): Promise<void> {
  const url = assertSafeUrl(value, allowPrivate);
  if (allowPrivate) return;
  await new Promise<void>((resolve, reject) => {
    guardedLookup(stripBrackets(url.hostname), { all: true }, (error) => {
      if (!error) return resolve();
      reject(error instanceof BlockedDestinationError ? error : new BlockedDestinationError("Destination hostname does not resolve"));
    });
  });
}

export interface OutboundRequest {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxResponseBytes: number;
  allowPrivate: boolean;
}

export interface OutboundResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Never follows redirects: a 3xx is returned to the caller as is. */
export function safeRequest(request: OutboundRequest): Promise<OutboundResponse> {
  const url = assertSafeUrl(request.url, request.allowPrivate);
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const outgoing = transport.request(url, {
      method: request.method,
      headers: { ...request.headers, ...(request.body !== undefined && { "content-length": Buffer.byteLength(request.body) }) },
      // A deadline for the whole exchange; a socket timeout alone lets a slow drip hold the worker.
      signal: AbortSignal.timeout(request.timeoutMs),
      agent: false,
      ...(request.allowPrivate ? {} : { lookup: guardedLookup }),
    });
    outgoing.on("error", reject);
    outgoing.on("response", (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).subarray(0, request.maxResponseBytes).toString("utf8"),
      });
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= request.maxResponseBytes) {
          finish();
          response.destroy();
        }
      });
      response.on("end", finish);
      response.on("error", reject);
    });
    outgoing.end(request.body);
  });
}
