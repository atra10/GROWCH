// Shared helpers: storage, sessions (signed cookies), password hashing.
import { getStore } from "@netlify/blobs"
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto"

export const COOKIE = "abs_session"
const SESSION_HOURS = 12

// One store per kind of data. Each record has its own key, so there is
// never a read-modify-write on a shared key.
//   members:   <memberId>                    -> Member JSON
//   events:    <eventId>                     -> Event JSON
//   attend:    <eventId>/<memberId>          -> Attendance JSON (self check-in)
//   excuse:    <eventId>/<memberId>          -> Excuse JSON (izin/sakit set by admin)
//   photos:    <eventId>/<memberId>          -> JPEG bytes
export const store = (name: string) => getStore({ name, consistency: "strong" })

export type Member = {
  id: string
  code: string
  name: string
  email?: string
  unit?: string
  pinSalt: string
  pinHash: string
  createdAt: string
}

export type Event = {
  id: string
  title: string
  description?: string
  location?: string
  opensAt: string
  closesAt: string
  createdAt: string
}

export type Attendance = {
  eventId: string
  memberId: string
  at: string
  ip?: string
  userAgent?: string
  photoBytes: number
  note?: string
}

export type Excuse = {
  eventId: string
  memberId: string
  status: "izin" | "sakit"
  note?: string
  at: string
  // Set when the member submitted it themself (with a photo as proof).
  byMember?: boolean
  photoBytes?: number
  ip?: string
  // Set when the member first checked in as hadir and later changed to izin/sakit.
  prevHadirAt?: string
  prevHadirNote?: string
}

export type Session = { sub: string; role: "member" | "admin"; exp: number }

// ---------- responses ----------
export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  })
export const fail = (message: string, status = 400) => json({ error: message }, status)

// ---------- ids & secrets ----------
export const newId = (bytes = 9) => randomBytes(bytes).toString("base64url")

export function newPin(): string {
  // 6 digits, uniform
  const n = randomBytes(4).readUInt32BE(0) % 1_000_000
  return n.toString().padStart(6, "0")
}

export function hashPin(pin: string, salt = randomBytes(16).toString("base64url")) {
  const hash = scryptSync(pin, salt, 32).toString("base64url")
  return { salt, hash }
}

export function checkPin(pin: string, salt: string, hash: string) {
  const a = scryptSync(pin, salt, 32)
  const b = Buffer.from(hash, "base64url")
  return a.length === b.length && timingSafeEqual(a, b)
}

export function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

function secret(): string {
  const s = Netlify.env.get("SESSION_SECRET")
  if (!s || s.length < 32) throw new Error("SESSION_SECRET belum diatur (minimal 32 karakter)")
  return s
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url")

export function signValue(obj: unknown): string {
  const payload = Buffer.from(JSON.stringify(obj)).toString("base64url")
  return `${payload}.${sign(payload)}`
}

export function readSigned<T>(value: string | undefined): T | null {
  if (!value) return null
  const [payload, sig] = value.split(".")
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return null
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString())
  } catch {
    return null
  }
}

export function sessionCookie(sub: string, role: Session["role"]) {
  const s: Session = { sub, role, exp: Date.now() + SESSION_HOURS * 3600_000 }
  return `${COOKIE}=${signValue(s)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`
}
export const clearCookie = (name = COOKIE) => `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`

export function getCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.get("cookie") || ""
  for (const part of raw.split(";")) {
    const i = part.indexOf("=")
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
}

export function readSession(req: Request): Session | null {
  const s = readSigned<Session>(getCookie(req, COOKIE))
  if (!s || s.exp < Date.now()) return null
  return s
}

// Blocks cross-site form posts: state-changing requests must come from our own origin.
export function sameOrigin(req: Request): boolean {
  if (req.method === "GET" || req.method === "HEAD") return true
  const origin = req.headers.get("origin")
  if (!origin) return false
  return origin === new URL(req.url).origin
}

// ---------- members ----------
export async function allMembers(): Promise<Member[]> {
  const s = store("members")
  const { blobs } = await s.list()
  const list = await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" }) as Promise<Member | null>))
  return list.filter((m): m is Member => !!m).sort((a, b) => a.code.localeCompare(b.code, "id", { numeric: true }))
}

// Member code = No Serdik. Numbers shorter than 3 digits get leading zeros (31 -> 031),
// because spreadsheets often drop them.
export function normalizeCode(raw: string): string {
  const code = String(raw ?? "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20)
  return /^\d{1,2}$/.test(code) ? code.padStart(3, "0") : code
}

export async function findMemberByCode(code: string): Promise<Member | null> {
  const wanted = normalizeCode(code)
  return (await allMembers()).find((m) => m.code.toUpperCase() === wanted) ?? null
}

export const publicMember = (m: Member) => ({ id: m.id, code: m.code, name: m.name, email: m.email ?? "", unit: m.unit ?? "" })

// ---------- events ----------
export async function allEvents(): Promise<Event[]> {
  const s = store("events")
  const { blobs } = await s.list()
  const list = await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" }) as Promise<Event | null>))
  return list.filter((e): e is Event => !!e).sort((a, b) => b.opensAt.localeCompare(a.opensAt))
}

export function eventState(e: Event, now = Date.now()): "upcoming" | "open" | "closed" {
  if (now < Date.parse(e.opensAt)) return "upcoming"
  if (now > Date.parse(e.closesAt)) return "closed"
  return "open"
}

// Keys "<eventId>/<memberId>" in a store, grouped by event.
export async function pairs(storeName: string, eventId?: string): Promise<{ eventId: string; memberId: string }[]> {
  const { blobs } = await store(storeName).list(eventId ? { prefix: `${eventId}/` } : {})
  return blobs.map((b) => {
    const [e, m] = b.key.split("/")
    return { eventId: e, memberId: m }
  })
}
