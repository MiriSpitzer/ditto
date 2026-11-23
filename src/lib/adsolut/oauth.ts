// lib/adsolut/oauth.ts
// OAuth2 authorization code flow voor de Adsolut API via het Wolters Kluwer account.
// Herbruikbaar: het login-script gebruikt dit vandaag, de nachtelijke sync later.
// UAT-omgeving: login-stg.wolterskluwer.eu i.p.v. login.wolterskluwer.eu

export type AdsolutTokens = {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  /** door ons toegevoegd: epoch ms waarop de access token vervalt */
  expires_at: number;
};

export type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
};

export function configFromEnv(): OAuthConfig {
  const req = (name: string) => {
    const v = process.env[name];
    if (!v) throw new Error(`Ontbrekende env var: ${name}`);
    return v;
  };
  return {
    clientId: req("ADSOLUT_CLIENT_ID"),
    clientSecret: req("ADSOLUT_CLIENT_SECRET"),
    redirectUri: process.env.ADSOLUT_REDIRECT_URI ?? "http://localhost:443/callback",
    // Controleer deze twee in het developer portal!
    authorizeUrl:
      process.env.ADSOLUT_AUTHORIZE_URL ?? "https://login.wolterskluwer.eu/auth/core/connect/authorize",
    tokenUrl: process.env.ADSOLUT_TOKEN_URL ?? "https://login.wolterskluwer.eu/auth/core/connect/token",
    // Fase 1 = alleen lezen: geen WK.BE.Accounting / WK.BE.Accounting.Write
    scopes: (
      process.env.ADSOLUT_SCOPES ??
      "openid profile offline_access IDLang WK.BE.Administrations WK.BE.Accounting.Read WK.BE.Documents WK.GraphAPI.User"
    ).split(/\s+/).filter(Boolean),
  };
}

// Volgens de Adsolut-docs: enkel Authorization Code flow, geen PKCE.
export function buildAuthorizeUrl(cfg: OAuthConfig, state: string): string {
  const url = new URL(cfg.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    scope: cfg.scopes.join(" "),
    redirect_uri: cfg.redirectUri,
    state, // CSRF-bescherming; wordt ongewijzigd teruggestuurd
  }).toString();
  return url.toString();
}

async function tokenRequest(cfg: OAuthConfig, body: Record<string, string>): Promise<AdsolutTokens> {
  const res = await fetch(cfg.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64"),
    },
    // Docs vragen client_id/secret in de body ÉN als Basic Auth
    body: new URLSearchParams({ ...body, client_id: cfg.clientId, client_secret: cfg.clientSecret }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Token endpoint ${res.status}: ${text}`);
  const json = JSON.parse(text);
  return { ...json, expires_at: Date.now() + json.expires_in * 1000 };
}

export function exchangeCode(cfg: OAuthConfig, code: string) {
  return tokenRequest(cfg, {
    grant_type: "authorization_code",
    code,
    redirect_uri: cfg.redirectUri,
  });
}

/**
 * Access token: 60 min. Refresh token: 1 maand, sliding (elke refresh verlengt).
 * Sla de teruggegeven refresh token dus telkens op.
 */
export async function refreshTokens(cfg: OAuthConfig, refreshToken: string): Promise<AdsolutTokens> {
  const t = await tokenRequest(cfg, { grant_type: "refresh_token", refresh_token: refreshToken });
  return { ...t, refresh_token: t.refresh_token ?? refreshToken };
}