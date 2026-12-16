import { z } from "zod";
import type { Authenticator } from "./auth-types.js";
import { timingSafeEqualString } from "./timing.js";
import type { Principal } from "./types.js";

const apiKeySchema = z
  .array(
    z.object({
      name: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[A-Za-z0-9._-]+$/),
      key: z.string().min(16).max(256),
      scopes: z.array(z.string().trim().min(1).max(64)).min(1).max(32),
    }),
  )
  .max(100);

export interface ApiKeyRecord {
  name: string;
  key: string;
  scopes: string[];
}

export function parseApiKeys(raw: string | undefined): ApiKeyRecord[] {
  if (raw === undefined || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("API_KEYS is not valid JSON");
  }
  const result = apiKeySchema.safeParse(parsed);
  if (!result.success) throw new Error("API_KEYS does not match the expected shape");
  const names = new Set<string>();
  for (const entry of result.data) {
    if (names.has(entry.name)) throw new Error("API_KEYS contains a duplicate name");
    names.add(entry.name);
  }
  return result.data;
}

export function anonymousAuth<TEnv>(): Authenticator<TEnv> {
  return {
    type: "none",
    async authenticate() {
      return {
        ok: true,
        principal: { id: "anonymous", type: "anonymous", scopes: [] },
      };
    },
  };
}

export function apiKeyAuth<TEnv>(options: {
  keys: (env: TEnv) => string | undefined;
  optional?: boolean;
  realm?: string;
}): Authenticator<TEnv> {
  const realm = sanitizeRealm(options.realm ?? "plugkit");
  return {
    type: "api-key",
    async authenticate(request, env) {
      const presented = presentedCredential(request);
      if (!presented) {
        if (options.optional) {
          return {
            ok: true,
            principal: { id: "anonymous", type: "anonymous", scopes: [] },
          };
        }
        return unauthorized(realm);
      }
      if (presented.malformed || presented.token.length < 16 || presented.token.length > 256) {
        await timingSafeEqualString(presented.token.slice(0, 256), "invalid-token-placeholder");
        return unauthorized(realm);
      }
      let keys: ApiKeyRecord[];
      try {
        keys = parseApiKeys(options.keys(env));
      } catch (error) {
        return {
          ok: false,
          status: 401,
          message: "Unauthorized",
          wwwAuthenticate: `Bearer realm="${realm}"`,
          logMessage: error instanceof Error ? error.message : "API key configuration is invalid",
        };
      }
      let matched: ApiKeyRecord | undefined;
      for (const candidate of keys) {
        const same = await timingSafeEqualString(candidate.key, presented.token);
        if (same) matched = candidate;
      }
      if (!matched) return unauthorized(realm);
      return {
        ok: true,
        principal: {
          id: matched.name,
          type: "api-key",
          name: matched.name,
          scopes: matched.scopes,
        },
      };
    },
  };
}

export function oauthAuth<TEnv>(options: {
  authorizationServers: readonly string[] | ((env: TEnv) => readonly string[]);
  scopesSupported?: readonly string[];
  realm?: string;
  verify: (token: string, env: TEnv) => Promise<Principal | null>;
}): Authenticator<TEnv> {
  const realm = sanitizeRealm(options.realm ?? "plugkit");
  const scopesSupported = [...(options.scopesSupported ?? [])];
  if (Array.isArray(options.authorizationServers)) {
    for (const server of options.authorizationServers) assertHttpsUrl(server);
  }
  return {
    type: "oauth",
    scopesSupported,
    authorizationServers(env) {
      const servers =
        typeof options.authorizationServers === "function"
          ? options.authorizationServers(env)
          : options.authorizationServers;
      return [...servers].filter((server) => {
        try {
          assertHttpsUrl(server);
          return true;
        } catch {
          return false;
        }
      });
    },
    async authenticate(request, env) {
      const presented = presentedCredential(request, { allowApiKeyHeader: false });
      if (!presented || presented.malformed) return unauthorized(realm, true);
      try {
        const principal = await options.verify(presented.token, env);
        if (!principal) return unauthorized(realm, true);
        if (principal.type !== "oauth" || !principal.id) return unauthorized(realm, true);
        return { ok: true, principal };
      } catch (error) {
        return {
          ok: false,
          status: 401,
          message: "Unauthorized",
          wwwAuthenticate: `Bearer realm="${realm}", error="invalid_token"`,
          logMessage: error instanceof Error ? error.message : "Token verification failed",
        };
      }
    },
  };
}

export function hasScopes(principal: Principal, required: readonly string[]): boolean {
  if (required.length === 0) return true;
  if (principal.scopes.includes("*")) return true;
  return required.every((scope) => principal.scopes.includes(scope));
}

function unauthorized(
  realm: string,
  oauth = false,
): {
  ok: false;
  status: 401;
  message: string;
  wwwAuthenticate: string;
} {
  return {
    ok: false,
    status: 401,
    message: "Unauthorized",
    wwwAuthenticate: oauth
      ? `Bearer realm="${realm}", error="invalid_token"`
      : `Bearer realm="${realm}"`,
  };
}

function presentedCredential(
  request: Request,
  options?: { allowApiKeyHeader?: boolean },
): { token: string; malformed: boolean } | null {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    if (!match?.[1]) return { token: "", malformed: true };
    return { token: match[1], malformed: false };
  }
  if (options?.allowApiKeyHeader === false) return null;
  const apiKey = request.headers.get("x-api-key");
  if (apiKey === null || apiKey.trim() === "") return null;
  if (/\s/.test(apiKey)) return { token: "", malformed: true };
  return { token: apiKey.trim(), malformed: false };
}

function sanitizeRealm(realm: string): string {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(realm)) {
    throw new Error("Auth realm contains unsupported characters");
  }
  return realm;
}

function assertHttpsUrl(value: string): void {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Authorization servers must be https URLs");
  }
}
