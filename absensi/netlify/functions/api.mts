// Main API for members and admin.
import type { Config, Context } from "@netlify/functions"
import {
  type Attendance,
  type Event,
  type Excuse,
  type Member,
  type Session,
  allEvents,
  allMembers,
  checkPin,
  eventState,
  fail,
  hashPin,
  json,
  normalizeCode,
  newId,
  newPin,
  pairs,
  publicMember,
  readSession,
  sameOrigin,
  store,
} from "../../lib/core.mts"

const MAX_PHOTO_BYTES = 3 * 1024 * 1024

type Status = "hadir" | "izin" | "sakit" | "alpa" | "belum"
const LABEL: Record<Status, string> = { hadir: "Hadir", izin: "Izin/ALP", sakit: "Sakit", alpa: "Alpa", belum: "Belum" }

// Status set by an admin. It wins over whatever the member sent; the member's photo is kept.
type Override = { status: "hadir" | "izin" | "sakit" | "alpa"; note?: string; at: string }
const ADMIN_STATUSES = ["hadir", "izin", "sakit", "alpa"]

async function readStatuses(storeName: string, eventId?: string) {
  const s = store(storeName)
  const out = new Map<string, string>()
  const keys = await pairs(storeName, eventId)
  await Promise.all(
    keys.map(async (p) => {
      const k = `${p.eventId}/${p.memberId}`
      const v = (await s.get(k, { type: "json" })) as { status?: string } | null
      if (v?.status) out.set(k, v.status)
    }),
  )
  return out
}

async function statusMap(eventId?: string) {
  const [att, excused, overrides] = await Promise.all([pairs("attend", eventId), readStatuses("excuse", eventId), readStatuses("override", eventId)])
  const present = new Set(att.map((p) => `${p.eventId}/${p.memberId}`))
  return (ev: Event, memberId: string): Status => {
    const k = `${ev.id}/${memberId}`
    const o = overrides.get(k)
    if (o) return o as Status
    if (present.has(k)) return "hadir"
    const x = excused.get(k)
    if (x) return x as Status
    return eventState(ev) === "closed" ? "alpa" : "belum"
  }
}

async function readBody<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T
  } catch {
    return null
  }
}

function cleanText(v: unknown, max = 200) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max)
}

// Default PIN rule: 3-digit No Serdik + "001" (e.g. code 130 -> PIN 130001).
// Codes that are not 3 digits get a random PIN.
function defaultPin(code: string) {
  return /^\d{3}$/.test(code) ? `${code}001` : newPin()
}

function nextCode(existing: Set<string>, n: number) {
  let code: string
  do {
    code = `A${String(n++).padStart(3, "0")}`
  } while (existing.has(code))
  return { code, n }
}

// ---------- member routes ----------
async function me(session: Session) {
  if (session.role === "admin") return json({ role: "admin" })
  const m = (await store("members").get(session.sub, { type: "json" })) as Member | null
  if (!m) return fail("Akun tidak ditemukan", 401)
  return json({ role: "member", member: publicMember(m) })
}

async function myEvents(session: Session) {
  const [events, status, photos, overrides] = await Promise.all([allEvents(), statusMap(), pairs("photos"), pairs("override")])
  const mine = new Set(photos.filter((p) => p.memberId === session.sub).map((p) => p.eventId))
  const locked = new Set(overrides.filter((p) => p.memberId === session.sub).map((p) => p.eventId))
  return json({
    now: new Date().toISOString(),
    events: events.map((e) => ({ ...e, state: eventState(e), status: status(e, session.sub), photo: mine.has(e.id), locked: locked.has(e.id) })),
  })
}

async function checkin(req: Request, session: Session, context: Context) {
  const body = await readBody<{ eventId?: string; photo?: string; note?: string; status?: string }>(req)
  const kind = body?.status ?? "hadir"
  if (kind !== "hadir" && kind !== "izin" && kind !== "sakit") return fail("Pilihan tidak valid")
  if (!body?.eventId || !body.photo) return fail("Foto bukti wajib dilampirkan")
  const ev = (await store("events").get(body.eventId, { type: "json" })) as Event | null
  if (!ev) return fail("Kegiatan tidak ditemukan", 404)
  const state = eventState(ev)
  if (state === "closed") return fail("Absensi kegiatan ini sudah ditutup")
  // Izin/ALP and sakit may be sent before the event opens; hadir only while it is open.
  if (kind === "hadir" && state !== "open") return fail("Absensi kegiatan ini belum dibuka")

  const m = body.photo.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/)
  if (!m) return fail("Format foto tidak valid")
  const bytes = Buffer.from(m[1], "base64")
  if (bytes.length < 2000 || bytes.length > MAX_PHOTO_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return fail("Foto tidak valid atau terlalu besar")
  }

  const key = `${ev.id}/${session.sub}`
  const done = "Anda sudah mengirim absensi untuk kegiatan ini"
  if (await store("override").getMetadata(key)) return fail("Status Anda untuk kegiatan ini sudah ditetapkan admin", 409)
  // A member may change hadir -> izin/ALP or sakit while the event is not closed.
  // Izin/ALP and sakit are final.
  const hadir = (await store("attend").get(key, { type: "json" })) as Attendance | null
  if (hadir && kind === "hadir") return fail(done, 409)
  const prev = (await store("excuse").get(key, { type: "json" })) as Excuse | null
  if (prev?.byMember) return fail("Izin/ALP atau sakit yang sudah dikirim tidak bisa diubah", 409)

  await store("photos").set(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer)

  if (kind !== "hadir") {
    const x: Excuse = {
      eventId: ev.id,
      memberId: session.sub,
      status: kind,
      note: cleanText(body.note, 300) || undefined,
      at: new Date().toISOString(),
      byMember: true,
      photoBytes: bytes.length,
      ip: context.ip,
      prevHadirAt: hadir?.at,
      prevHadirNote: hadir?.note,
    }
    await store("excuse").setJSON(key, x)
    if (hadir) await Promise.all([store("attend").delete(key), store("notes").delete(key)])
    return json({ ok: true, at: x.at, status: kind })
  }
  const record: Attendance = {
    eventId: ev.id,
    memberId: session.sub,
    at: new Date().toISOString(),
    ip: context.ip,
    userAgent: cleanText(req.headers.get("user-agent"), 300),
    photoBytes: bytes.length,
    note: cleanText(body.note, 300) || undefined,
  }
  const { modified } = await store("attend").setJSON(key, record, { onlyIfNew: true })
  if (!modified) return fail(done, 409)
  // Separate small store so the full recap can read only the notes, not every attendance record.
  if (record.note) await store("notes").setJSON(key, { note: record.note })
  return json({ ok: true, at: record.at, status: "hadir" })
}

async function changePin(req: Request, session: Session) {
  const body = await readBody<{ oldPin?: string; newPin?: string }>(req)
  const s = store("members")
  const m = (await s.get(session.sub, { type: "json" })) as Member | null
  if (!m || !body) return fail("Data tidak valid")
  if (!checkPin(String(body.oldPin ?? ""), m.pinSalt, m.pinHash)) return fail("PIN lama salah", 401)
  if (!/^\d{6}$/.test(String(body.newPin ?? ""))) return fail("PIN baru harus 6 angka")
  const { salt, hash } = hashPin(String(body.newPin))
  await s.setJSON(m.id, { ...m, pinSalt: salt, pinHash: hash })
  return json({ ok: true })
}

async function photo(session: Session, eventId: string, memberId: string) {
  if (session.role !== "admin" && session.sub !== memberId) return fail("Tidak diizinkan", 403)
  const data = await store("photos").get(`${eventId}/${memberId}`, { type: "arrayBuffer" })
  if (!data) return new Response("Not found", { status: 404 })
  return new Response(data, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } })
}

// ---------- admin routes ----------
async function addMembers(req: Request) {
  const body = await readBody<{ members?: { name?: string; code?: string; email?: string; unit?: string }[] }>(req)
  const input = (body?.members ?? []).filter((x) => cleanText(x.name))
  if (!input.length) return fail("Tidak ada nama anggota")
  if (input.length > 300) return fail("Maksimal 300 anggota sekali tambah")

  const existing = await allMembers()
  const codes = new Set(existing.map((m) => m.code.toUpperCase()))
  let n = existing.length + 1
  const created: { code: string; name: string; email: string; unit: string; pin: string }[] = []
  const s = store("members")

  for (const x of input) {
    let code = normalizeCode(cleanText(x.code, 20))
    if (!code || codes.has(code)) ({ code, n } = nextCode(codes, n))
    codes.add(code)
    const pin = defaultPin(code)
    const { salt, hash } = hashPin(pin)
    const m: Member = {
      id: newId(),
      code,
      name: cleanText(x.name, 120),
      email: cleanText(x.email, 200).toLowerCase() || undefined,
      unit: cleanText(x.unit, 120) || undefined,
      pinSalt: salt,
      pinHash: hash,
      createdAt: new Date().toISOString(),
    }
    await s.setJSON(m.id, m)
    created.push({ code, name: m.name, email: m.email ?? "", unit: m.unit ?? "", pin })
  }
  return json({ created })
}

async function editMember(req: Request, id: string) {
  const s = store("members")
  const m = (await s.get(id, { type: "json" })) as Member | null
  if (!m) return fail("Anggota tidak ditemukan", 404)
  const body = await readBody<{ name?: string; code?: string; email?: string; unit?: string }>(req)
  if (!body) return fail("Data tidak valid")
  const next = { ...m }
  if (body.name !== undefined) next.name = cleanText(body.name, 120) || m.name
  if (body.email !== undefined) next.email = cleanText(body.email, 200).toLowerCase() || undefined
  if (body.unit !== undefined) next.unit = cleanText(body.unit, 120) || undefined
  if (body.code !== undefined) {
    const code = normalizeCode(cleanText(body.code, 20))
    if (!code) return fail("Kode tidak boleh kosong")
    const clash = (await allMembers()).find((o) => o.id !== id && o.code.toUpperCase() === code)
    if (clash) return fail(`Kode ${code} sudah dipakai ${clash.name}`)
    next.code = code
  }
  await s.setJSON(id, next)
  return json({ member: publicMember(next) })
}

async function resetPin(id: string) {
  const s = store("members")
  const m = (await s.get(id, { type: "json" })) as Member | null
  if (!m) return fail("Anggota tidak ditemukan", 404)
  const pin = defaultPin(m.code)
  const { salt, hash } = hashPin(pin)
  await s.setJSON(id, { ...m, pinSalt: salt, pinHash: hash })
  return json({ code: m.code, name: m.name, pin })
}

async function saveEvent(req: Request, id?: string) {
  const body = await readBody<Partial<Event>>(req)
  if (!body) return fail("Data tidak valid")
  const s = store("events")
  const prev = id ? ((await s.get(id, { type: "json" })) as Event | null) : null
  if (id && !prev) return fail("Kegiatan tidak ditemukan", 404)
  const title = cleanText(body.title ?? prev?.title, 150)
  const opens = Date.parse(String(body.opensAt ?? prev?.opensAt))
  const closes = Date.parse(String(body.closesAt ?? prev?.closesAt))
  if (!title) return fail("Nama kegiatan wajib diisi")
  if (!Number.isFinite(opens) || !Number.isFinite(closes) || closes <= opens) {
    return fail("Waktu tutup absensi harus setelah waktu buka")
  }
  const ev: Event = {
    id: prev?.id ?? newId(),
    title,
    description: cleanText(body.description ?? prev?.description, 1000) || undefined,
    location: cleanText(body.location ?? prev?.location, 200) || undefined,
    opensAt: new Date(opens).toISOString(),
    closesAt: new Date(closes).toISOString(),
    createdAt: prev?.createdAt ?? new Date().toISOString(),
  }
  await s.setJSON(ev.id, ev)
  return json({ event: ev })
}

async function deleteByPrefix(storeName: string, prefix: string) {
  const s = store(storeName)
  const { blobs } = await s.list({ prefix })
  await Promise.all(blobs.map((b) => s.delete(b.key)))
}

async function deleteEvent(id: string) {
  await Promise.all(["attend", "excuse", "photos", "notes", "override"].map((n) => deleteByPrefix(n, `${id}/`)))
  await store("events").delete(id)
  return json({ ok: true })
}

async function deleteMember(id: string) {
  // Keep past attendance records out of the recap by removing them too.
  const stores = ["attend", "excuse", "photos", "notes", "override"]
  await Promise.all(
    stores.map(async (n) => {
      const s = store(n)
      const { blobs } = await s.list()
      await Promise.all(blobs.filter((b) => b.key.endsWith(`/${id}`)).map((b) => s.delete(b.key)))
    }),
  )
  await store("members").delete(id)
  return json({ ok: true })
}

async function adminEvents() {
  const [events, members, status] = await Promise.all([allEvents(), allMembers(), statusMap()])
  const count = (e: Event, wanted: Status[]) => members.filter((m) => wanted.includes(status(e, m.id))).length
  return json({
    totalMembers: members.length,
    events: events.map((e) => ({ ...e, state: eventState(e), hadir: count(e, ["hadir"]), excused: count(e, ["izin", "sakit"]) })),
  })
}

async function roster(eventId: string) {
  const ev = (await store("events").get(eventId, { type: "json" })) as Event | null
  if (!ev) return fail("Kegiatan tidak ditemukan", 404)
  const members = await allMembers()
  const att = store("attend")
  const exc = store("excuse")
  const ovr = store("override")
  const rows = await Promise.all(
    members.map(async (m) => {
      const [a, x, o] = await Promise.all([
        att.get(`${eventId}/${m.id}`, { type: "json" }) as Promise<Attendance | null>,
        exc.get(`${eventId}/${m.id}`, { type: "json" }) as Promise<Excuse | null>,
        ovr.get(`${eventId}/${m.id}`, { type: "json" }) as Promise<Override | null>,
      ])
      // What the member sent (or an older admin izin/sakit), before any admin override.
      const sent: Status = a ? "hadir" : x ? x.status : eventState(ev) === "closed" ? "alpa" : "belum"
      const status: Status = o ? o.status : sent
      const fromMember = !a && !!x?.byMember
      return {
        ...publicMember(m),
        status,
        sent,
        adminStatus: o?.status ?? "",
        byAdmin: !!o,
        sentByMember: !!a || fromMember,
        at: a?.at ?? (fromMember ? x!.at : null),
        note: o?.note ?? a?.note ?? x?.note ?? "",
        memberNote: o ? a?.note ?? x?.note ?? "" : "",
        prevHadirAt: !a && x?.prevHadirAt ? x.prevHadirAt : null,
        ip: a?.ip ?? (fromMember ? x!.ip ?? "" : ""),
        photo: !!a || (fromMember && !!x!.photoBytes),
        byMember: fromMember,
      }
    }),
  )
  return json({ event: { ...ev, state: eventState(ev) }, rows })
}

async function setExcuse(req: Request, eventId: string) {
  const body = await readBody<{ memberId?: string; status?: string | null; note?: string }>(req)
  if (!body?.memberId) return fail("Data tidak valid")
  const key = `${eventId}/${body.memberId}`
  if (!body.status) {
    // Back to automatic: the member's own submission counts again.
    await store("override").delete(key)
    const prev = (await store("excuse").get(key, { type: "json" })) as Excuse | null
    if (prev && !prev.byMember) await store("excuse").delete(key) // older admin-set izin/sakit
    return json({ ok: true })
  }
  if (!ADMIN_STATUSES.includes(body.status)) return fail("Status tidak valid")
  const o: Override = { status: body.status as Override["status"], note: cleanText(body.note, 300) || undefined, at: new Date().toISOString() }
  await store("override").setJSON(key, o)
  return json({ ok: true })
}

async function recap() {
  const [events, members, status] = await Promise.all([allEvents(), allMembers(), statusMap()])
  const counted = events.filter((e) => eventState(e) !== "upcoming")
  const rows = members.map((m) => {
    const t = { hadir: 0, izin: 0, sakit: 0, alpa: 0, belum: 0 }
    for (const e of counted) t[status(e, m.id)]++
    return { ...publicMember(m), ...t }
  })
  return json({ events: counted.length, rows })
}

function csvCell(v: unknown) {
  const s = String(v ?? "")
  return /[",\n;]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s
}

// Notes per "<eventId>/<memberId>": the member's own check-in note, else the admin's izin/sakit note.
async function noteMap() {
  const notes = new Map<string, string>()
  const read = async (storeName: string) => {
    const s = store(storeName)
    const keys = await pairs(storeName)
    await Promise.all(
      keys.map(async (p) => {
        const k = `${p.eventId}/${p.memberId}`
        const v = (await s.get(k, { type: "json" })) as { note?: string } | null
        if (v?.note && !notes.has(k)) notes.set(k, v.note)
      }),
    )
  }
  await read("override")
  await read("notes")
  await read("excuse")
  return notes
}

async function exportCsv() {
  const [events, members, status, notes] = await Promise.all([allEvents(), allMembers(), statusMap(), noteMap()])
  const ordered = [...events].reverse()
  const head = ["Kode", "Nama", "Email", "Unit", ...ordered.flatMap((e) => [`${e.title} (${e.opensAt.slice(0, 10)})`, "Keterangan"])]
  const lines = [head, ...members.map((m) => [m.code, m.name, m.email ?? "", m.unit ?? "", ...ordered.flatMap((e) => [LABEL[status(e, m.id)], notes.get(`${e.id}/${m.id}`) ?? ""])])]
  const csv = "﻿" + lines.map((r) => r.map(csvCell).join(",")).join("\r\n")
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="rekap-absensi-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  })
}

// ---------- router ----------
export default async (req: Request, context: Context) => {
  if (!sameOrigin(req)) return fail("Permintaan ditolak", 403)
  const session = readSession(req)
  if (!session) return fail("Silakan masuk terlebih dahulu", 401)

  const path = new URL(req.url).pathname.replace(/^\/api\//, "").split("/").filter(Boolean)
  const [a, b, c, d] = path
  const M = req.method

  try {
    if (a === "me" && M === "GET") return await me(session)
    if (a === "photo" && b && c && M === "GET") return await photo(session, b, c)

    if (session.role === "member") {
      if (a === "events" && M === "GET") return await myEvents(session)
      if (a === "checkin" && M === "POST") return await checkin(req, session, context)
      if (a === "pin" && M === "POST") return await changePin(req, session)
      return fail("Tidak ditemukan", 404)
    }

    // admin
    if (a !== "admin") return fail("Tidak ditemukan", 404)
    if (b === "members") {
      if (!c && M === "GET") return json({ members: (await allMembers()).map(publicMember) })
      if (!c && M === "POST") return await addMembers(req)
      if (c && d === "reset-pin" && M === "POST") return await resetPin(c)
      if (c && !d && M === "PATCH") return await editMember(req, c)
      if (c && !d && M === "DELETE") return await deleteMember(c)
    }
    if (b === "events") {
      if (!c && M === "GET") return await adminEvents()
      if (!c && M === "POST") return await saveEvent(req)
      if (c && !d && M === "GET") return await roster(c)
      if (c && !d && M === "PATCH") return await saveEvent(req, c)
      if (c && !d && M === "DELETE") return await deleteEvent(c)
      if (c && d === "excuse" && M === "POST") return await setExcuse(req, c)
    }
    if (b === "recap" && M === "GET") return await recap()
    if (b === "export.csv" && M === "GET") return await exportCsv()
    return fail("Tidak ditemukan", 404)
  } catch (err) {
    console.error(err)
    return fail("Terjadi kesalahan di server, coba lagi", 500)
  }
}

export const config: Config = { path: ["/api/me", "/api/events", "/api/checkin", "/api/pin", "/api/photo/*", "/api/admin/*"] }
