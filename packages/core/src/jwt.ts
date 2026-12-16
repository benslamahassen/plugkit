import type { Principal } from "./types.js";

interface Jwk {
  kty?: string;
  kid?: string;
  alg?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
  use?: string;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface JwtClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nbf?: unknown;
  scope?: unknown;
  scp?: unknown;
}

export interface JwtVerifierOptions {
  jwksUrl: string;
  issuer: string;
  audience: string;
  clockSkewSec?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function createJwtVerifier(
  options: JwtVerifierOptions,
): (token: string) => Promise<Principal | null> {
  assertHttpsUrl(options.jwksUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const skewMs = (options.clockSkewSec ?? 60) * 1000;
  let cache: { keys: Jwk[]; expiresAt: number } | null = null;

  return async (token) => {
    if (token.length < 20 || token.length > 16_384) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
    const header = decodeJson<JwtHeader>(encodedHeader);
    const claims = decodeJson<JwtClaims>(encodedPayload);
    if (!header || !claims) return null;
    if (header.alg !== "RS256" && header.alg !== "ES256") return null;
    const signature = base64UrlDecode(encodedSignature);
    if (!signature) return null;
    const keys = await loadKeys(
      fetchImpl,
      options.jwksUrl,
      () => cache,
      (next) => {
        cache = next;
      },
      now(),
    );
    const key = selectKey(keys, header);
    if (!key) return null;
    const signed = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
    const cryptoKey = await importKey(key, header.alg);
    if (!cryptoKey) return null;
    const valid = await crypto.subtle.verify(
      verifyAlgorithm(header.alg),
      cryptoKey,
      copyBytes(signature),
      copyBytes(signed),
    );
    if (!valid) return null;
    if (!claimsValid(claims, options.issuer, options.audience, now(), skewMs)) return null;
    const sub = claims.sub;
    if (typeof sub !== "string" || sub.length === 0 || sub.length > 256) return null;
    return {
      id: sub,
      type: "oauth",
      name: sub,
      scopes: readScopes(claims),
    };
  };
}

async function loadKeys(
  fetchImpl: typeof fetch,
  jwksUrl: string,
  getCache: () => { keys: Jwk[]; expiresAt: number } | null,
  setCache: (cache: { keys: Jwk[]; expiresAt: number }) => void,
  now: number,
): Promise<Jwk[]> {
  const cached = getCache();
  if (cached && cached.expiresAt > now) return cached.keys;
  const response = await fetchImpl(jwksUrl, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("JWKS fetch failed");
  const body = (await response.json()) as { keys?: unknown };
  if (!Array.isArray(body.keys)) throw new Error("JWKS document is invalid");
  const keys = body.keys.filter(isJwk);
  setCache({ keys, expiresAt: now + 10 * 60 * 1000 });
  return keys;
}

function selectKey(keys: Jwk[], header: JwtHeader): Jwk | null {
  const alg = header.alg;
  const matching = keys.filter((key) => {
    if (alg === "RS256" && key.kty !== "RSA") return false;
    if (alg === "ES256" && key.kty !== "EC") return false;
    if (key.alg && key.alg !== alg) return false;
    if (header.kid && key.kid !== header.kid) return false;
    return true;
  });
  if (header.kid) return matching[0] ?? null;
  return matching.length === 1 ? (matching[0] ?? null) : null;
}

async function importKey(key: Jwk, alg: "RS256" | "ES256"): Promise<CryptoKey | null> {
  try {
    return await crypto.subtle.importKey(
      "jwk",
      key as unknown as JsonWebKey,
      importAlgorithm(alg),
      false,
      ["verify"],
    );
  } catch {
    return null;
  }
}

interface WebCryptoAlgorithm {
  name: string;
  hash?: string;
  namedCurve?: string;
}

function importAlgorithm(alg: "RS256" | "ES256"): WebCryptoAlgorithm {
  if (alg === "RS256") return { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  return { name: "ECDSA", namedCurve: "P-256" };
}

function verifyAlgorithm(alg: "RS256" | "ES256"): WebCryptoAlgorithm {
  if (alg === "RS256") return { name: "RSASSA-PKCS1-v1_5" };
  return { name: "ECDSA", hash: "SHA-256" };
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

function claimsValid(
  claims: JwtClaims,
  issuer: string,
  audience: string,
  now: number,
  skewMs: number,
): boolean {
  if (claims.iss !== issuer) return false;
  if (!audienceMatches(claims.aud, audience)) return false;
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return false;
  if (claims.exp * 1000 + skewMs < now) return false;
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number" || claims.nbf * 1000 - skewMs > now) return false;
  }
  return true;
}

function audienceMatches(aud: unknown, expected: string): boolean {
  if (typeof aud === "string") return aud === expected;
  if (Array.isArray(aud)) return aud.some((entry) => entry === expected);
  return false;
}

function readScopes(claims: JwtClaims): string[] {
  if (typeof claims.scope === "string") {
    return claims.scope
      .split(" ")
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0);
  }
  if (Array.isArray(claims.scp)) {
    return claims.scp.filter(
      (scope): scope is string => typeof scope === "string" && scope.length > 0,
    );
  }
  return [];
}

function decodeJson<T>(segment: string): T | null {
  const bytes = base64UrlDecode(segment);
  if (!bytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

function base64UrlDecode(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded =
    input.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function isJwk(value: unknown): value is Jwk {
  if (!value || typeof value !== "object") return false;
  const key = value as Jwk;
  return key.kty === "RSA" || key.kty === "EC";
}

function assertHttpsUrl(value: string): void {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("jwksUrl must be an https URL");
  }
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
