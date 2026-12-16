import type { Principal } from "./types.js";

export interface AuthSuccess {
  ok: true;
  principal: Principal;
}

export interface AuthFailure {
  ok: false;
  status: 401 | 403;
  message: string;
  wwwAuthenticate?: string;
  /** Server log only. Never copy this into a response. */
  logMessage?: string;
}

export interface Authenticator<TEnv> {
  readonly type: "none" | "api-key" | "oauth";
  readonly scopesSupported?: readonly string[];
  authorizationServers?(env: TEnv): readonly string[];
  authenticate(request: Request, env: TEnv): Promise<AuthSuccess | AuthFailure>;
}
