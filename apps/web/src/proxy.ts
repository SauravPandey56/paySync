import { NextResponse, type NextRequest } from "next/server";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:4100";
const ADMIN_PATH = process.env.ADMIN_PANEL_PATH;
/** The admin pages live here on disk. The address itself always answers 404. */
const ADMIN_INTERNAL = "/internal-admin";
const isUnder = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Animation and chart libraries set style attributes, which nonces cannot cover.
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'", `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isUnder(pathname, "/api")) return NextResponse.rewrite(new URL(pathname + search, API_ORIGIN));

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);

  const isAdmin = ADMIN_PATH !== undefined && isUnder(pathname, ADMIN_PATH);
  let response: NextResponse;
  if (isAdmin) response = NextResponse.rewrite(new URL(ADMIN_INTERNAL + pathname.slice(ADMIN_PATH.length) + search, request.url), { request: { headers } });
  else if (isUnder(pathname, ADMIN_INTERNAL)) response = NextResponse.rewrite(new URL("/not-found", request.url), { request: { headers } });
  else response = NextResponse.next({ request: { headers } });

  response.headers.set("content-security-policy", policy);
  if (isAdmin) {
    response.headers.set("x-robots-tag", "noindex, nofollow");
    response.headers.set("cache-control", "no-store");
  }
  return response;
}

export const config = { matcher: "/((?!_next/static|_next/image|favicon.ico|icon.svg|product/).*)" };
