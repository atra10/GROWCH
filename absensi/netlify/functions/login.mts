// Login with member code + PIN, or admin password. Rate limited per IP.
import type { Config } from "@netlify/functions"
import { checkPin, clearCookie, fail, findMemberByCode, json, safeEqual, sameOrigin, sessionCookie } from "../../lib/core.mts"

export default async (req: Request) => {
  if (!sameOrigin(req)) return fail("Permintaan ditolak", 403)
  const url = new URL(req.url)

  if (url.pathname.endsWith("/logout")) {
    return json({ ok: true }, 200, { "set-cookie": clearCookie() })
  }

  let body: { code?: string; pin?: string; adminPassword?: string }
  try {
    body = await req.json()
  } catch {
    return fail("Data tidak valid")
  }

  if (typeof body.adminPassword === "string") {
    const expected = Netlify.env.get("ADMIN_PASSWORD")
    if (!expected || !safeEqual(body.adminPassword, expected)) return fail("Kata sandi admin salah", 401)
    return json({ ok: true, role: "admin" }, 200, { "set-cookie": sessionCookie("admin", "admin") })
  }

  const code = String(body.code ?? "").trim()
  const pin = String(body.pin ?? "").trim()
  if (!code || !/^\d{6}$/.test(pin)) return fail("Masukkan kode anggota dan PIN 6 angka")

  const member = await findMemberByCode(code)
  if (!member || !checkPin(pin, member.pinSalt, member.pinHash)) {
    return fail("Kode anggota atau PIN salah", 401)
  }
  return json({ ok: true, role: "member" }, 200, { "set-cookie": sessionCookie(member.id, "member") })
}

export const config: Config = {
  path: ["/api/login", "/api/logout"],
  method: ["POST"],
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"] },
}
