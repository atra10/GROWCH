// Login via Truth SSO (any OpenID Connect provider). Turned off until these
// environment variables are set in Netlify:
//   OIDC_ISSUER         e.g. https://sso.example.com/realms/truth
//   OIDC_CLIENT_ID
//   OIDC_CLIENT_SECRET
//   OIDC_MATCH_CLAIM    optional, claim matched against the member's email (default "email")
//   OIDC_SCOPE          optional, default "openid email profile"
// Register this redirect URI at the SSO provider: https://<site>/api/sso/callback
import type { Config } from "@netlify/functions"
import { createHash, randomBytes } from "node:crypto"
import { allMembers, clearCookie, getCookie, readSigned, sessionCookie, signValue } from "../../lib/core.mts"

const STATE_COOKIE = "abs_sso"

type Discovery = { authorization_endpoint: string; token_endpoint: string; userinfo_endpoint?: string }

function settings() {
  const issuer = Netlify.env.get("OIDC_ISSUER")
  const clientId = Netlify.env.get("OIDC_CLIENT_ID")
  const clientSecret = Netlify.env.get("OIDC_CLIENT_SECRET")
  if (!issuer || !clientId || !clientSecret) return null
  return {
    issuer: issuer.replace(/\/$/, ""),
    clientId,
    clientSecret,
    claim: Netlify.env.get("OIDC_MATCH_CLAIM") || "email",
    scope: Netlify.env.get("OIDC_SCOPE") || "openid email profile",
  }
}

async function discover(issuer: string): Promise<Discovery> {
  const res = await fetch(`${issuer}/.well-known/openid-configuration`)
  if (!res.ok) throw new Error(`Discovery gagal (${res.status})`)
  return res.json()
}

const back = (origin: string, error?: string) =>
  new Response(null, {
    status: 302,
    headers: { location: `${origin}/${error ? `?sso_error=${encodeURIComponent(error)}` : ""}` },
  })

export default async (req: Request) => {
  const url = new URL(req.url)
  const origin = url.origin
  const cfg = settings()
  const action = url.pathname.split("/").pop()

  if (action === "status") return Response.json({ enabled: !!cfg })
  if (!cfg) return back(origin, "SSO belum diaktifkan")

  const redirectUri = `${origin}/api/sso/callback`

  if (action === "start") {
    const d = await discover(cfg.issuer)
    const state = randomBytes(16).toString("base64url")
    const nonce = randomBytes(16).toString("base64url")
    const verifier = randomBytes(32).toString("base64url")
    const challenge = createHash("sha256").update(verifier).digest("base64url")
    const auth = new URL(d.authorization_endpoint)
    auth.search = new URLSearchParams({
      response_type: "code",
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      scope: cfg.scope,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString()
    const cookie = signValue({ state, nonce, verifier, exp: Date.now() + 10 * 60_000 })
    return new Response(null, {
      status: 302,
      headers: {
        location: auth.toString(),
        "set-cookie": `${STATE_COOKIE}=${cookie}; Path=/api/sso; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
      },
    })
  }

  if (action === "callback") {
    const saved = readSigned<{ state: string; verifier: string; exp: number }>(getCookie(req, STATE_COOKIE))
    const code = url.searchParams.get("code")
    if (url.searchParams.get("error")) return back(origin, url.searchParams.get("error_description") || "Login SSO dibatalkan")
    if (!saved || saved.exp < Date.now() || saved.state !== url.searchParams.get("state") || !code) {
      return back(origin, "Sesi login SSO kedaluwarsa, coba lagi")
    }

    const d = await discover(cfg.issuer)
    // Confidential client, code exchanged directly with the token endpoint over TLS.
    const tokenRes = await fetch(d.token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Basic " + Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64"),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: saved.verifier,
      }),
    })
    if (!tokenRes.ok) return back(origin, "Token SSO ditolak")
    const tokens = await tokenRes.json()

    let claims: Record<string, unknown> = {}
    if (d.userinfo_endpoint && tokens.access_token) {
      const ui = await fetch(d.userinfo_endpoint, { headers: { authorization: `Bearer ${tokens.access_token}` } })
      if (ui.ok) claims = await ui.json()
    }
    if (!claims[cfg.claim] && typeof tokens.id_token === "string") {
      const part = tokens.id_token.split(".")[1]
      claims = { ...JSON.parse(Buffer.from(part, "base64url").toString()), ...claims }
    }

    const value = String(claims[cfg.claim] ?? "").trim().toLowerCase()
    if (!value) return back(origin, `Akun SSO tidak memiliki ${cfg.claim}`)
    const member = (await allMembers()).find((m) => (m.email ?? "").trim().toLowerCase() === value)
    if (!member) return back(origin, `${value} belum terdaftar sebagai anggota. Hubungi admin.`)

    const headers = new Headers({ location: `${origin}/` })
    headers.append("set-cookie", sessionCookie(member.id, "member"))
    headers.append("set-cookie", clearCookie(STATE_COOKIE).replace("Path=/", "Path=/api/sso"))
    return new Response(null, { status: 302, headers })
  }

  return new Response("Not found", { status: 404 })
}

export const config: Config = { path: ["/api/sso/status", "/api/sso/start", "/api/sso/callback"], method: ["GET"] }
