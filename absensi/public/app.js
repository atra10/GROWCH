"use strict";
// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const app = $("#app");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (iso) => new Date(iso).toLocaleString("id-ID", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
const STATE = { open: "Dibuka", upcoming: "Belum dibuka", closed: "Ditutup" };
let me = null;

async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {}, credentials: "same-origin" };
  if (opts.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, init);
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/login") { me = null; renderLogin(); }
    if (res.status === 429) throw new Error("Terlalu banyak percobaan. Tunggu 1 menit lalu coba lagi.");
    throw new Error(data?.error || `Gagal (${res.status})`);
  }
  return data;
}

function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isErr ? " err" : "");
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), isErr ? 5000 : 3000);
}

const modal = $("#modal");
function openModal(html) {
  $("#modalBody").innerHTML = html;
  if (!modal.open) modal.showModal();
}
function closeModal() { modal.close(); }
modal.addEventListener("close", () => stopCamera());
modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

function download(name, text, type = "text/csv;charset=utf-8") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = (v) => { const s = String(v ?? ""); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows) => "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");

function toLocalInput(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function setHeader() {
  const who = $("#who");
  if (!me) { who.innerHTML = ""; return; }
  const label = me.role === "admin" ? "Admin" : `${esc(me.member.name)} · ${esc(me.member.code)}`;
  who.innerHTML = `<span>${label}</span>${me.role === "member" ? '<button id="pinBtn">Ganti PIN</button>' : ""}<button id="outBtn">Keluar</button>`;
  $("#outBtn").onclick = async () => { await api("/api/logout", { method: "POST" }).catch(() => {}); me = null; renderLogin(); };
  if ($("#pinBtn")) $("#pinBtn").onclick = changePinDialog;
}

// ---------- start ----------
async function boot() {
  const params = new URLSearchParams(location.search);
  const ssoError = params.get("sso_error");
  if (ssoError) history.replaceState(null, "", location.pathname);
  try {
    me = await fetch("/api/me", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null));
  } catch { me = null; }
  if (!me) renderLogin(ssoError);
  else if (me.role === "admin") renderAdmin();
  else renderMember();
}

// ---------- login ----------
async function renderLogin(error) {
  setHeader();
  const adminMode = location.hash === "#admin";
  app.innerHTML = `
  <div class="card narrow">
    <h1>${adminMode ? "Masuk Admin" : "Masuk"}</h1>
    <div id="ssoBox"></div>
    <form id="loginForm">
      ${adminMode
        ? `<label for="pw">Kata sandi admin</label><input id="pw" type="password" autocomplete="current-password" required>`
        : `<label for="code">Kode anggota (No Serdik)</label><input id="code" autocomplete="username" placeholder="mis. 130" inputmode="numeric" required autocapitalize="characters">
           <label for="pin">PIN (6 angka)</label><input id="pin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="current-password" required>`}
      <button class="primary big" type="submit">Masuk</button>
    </form>
    <p class="small muted center" style="margin-top:16px">${adminMode
      ? '<a href="#" id="toMember">Masuk sebagai anggota</a>'
      : 'Kode anggota = No Serdik (3 angka, mis. 031). PIN awal = No Serdik + 001 (mis. 031001). · <a href="#admin" id="toAdmin">Admin</a>'}</p>
  </div>`;
  if (error) toast(error, true);
  $("#toAdmin")?.addEventListener("click", () => setTimeout(() => renderLogin(), 0));
  $("#toMember")?.addEventListener("click", (e) => { e.preventDefault(); history.replaceState(null, "", location.pathname); renderLogin(); });

  $("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try {
      const body = adminMode ? { adminPassword: $("#pw").value } : { code: $("#code").value, pin: $("#pin").value };
      await api("/api/login", { method: "POST", body });
      if (adminMode) history.replaceState(null, "", location.pathname);
      await boot();
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  };

  if (!adminMode) {
    const sso = await fetch("/api/sso/status").then((r) => r.json()).catch(() => ({ enabled: false }));
    if (sso.enabled && $("#ssoBox")) {
      $("#ssoBox").innerHTML = `<a class="btn primary big" style="width:100%" href="/api/sso/start">Masuk dengan Truth SSO</a><div class="or">atau dengan kode &amp; PIN</div>`;
    }
  }
}

function changePinDialog() {
  openModal(`<h3>Ganti PIN</h3>
  <form id="pinForm">
    <label>PIN lama</label><input id="op" type="password" inputmode="numeric" maxlength="6" required>
    <label>PIN baru (6 angka)</label><input id="np" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required>
    <div class="row" style="margin-top:16px;justify-content:flex-end"><button type="button" onclick="closeModal()">Batal</button><button class="primary">Simpan</button></div>
  </form>`);
  $("#pinForm").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/pin", { method: "POST", body: { oldPin: $("#op").value, newPin: $("#np").value } }); closeModal(); toast("PIN berhasil diganti"); }
    catch (err) { toast(err.message, true); }
  };
}

// ---------- member ----------
const LABEL = { hadir: "Hadir", izin: "Izin/ALP", sakit: "Sakit", alpa: "Alpa", belum: "Belum" };
const chip = (status) => `<span class="chip ${status}">${LABEL[status] || status}</span>`;

async function renderMember() {
  setHeader();
  app.innerHTML = `<p class="muted center">Memuat kegiatan…</p>`;
  let data;
  try { data = await api("/api/events"); } catch (err) { app.innerHTML = `<p class="center">${esc(err.message)}</p>`; return; }
  const open = data.events.filter((e) => e.state === "open");
  const upcoming = data.events.filter((e) => e.state === "upcoming").reverse();
  const closed = data.events.filter((e) => e.state === "closed");
  const actions = (e) => {
    if (e.locked) return `${chip(e.status)}<div class="small muted">ditetapkan admin</div>`;
    if (e.status === "hadir" && e.state !== "closed") return `${chip("hadir")}
      <div class="row" style="justify-content:flex-end;margin-top:6px"><span class="small muted">Ubah ke:</span>
      <button data-kind="izin" data-change="1" data-ev="${esc(e.id)}">Izin/ALP</button>
      <button data-kind="sakit" data-change="1" data-ev="${esc(e.id)}">Sakit</button></div>`;
    if (e.status === "hadir" || (e.photo && e.status !== "belum")) return chip(e.status);
    if (e.state === "closed") return chip(e.status);
    // Not sent yet (or only marked by admin): offer the three options.
    const admin = e.status === "izin" || e.status === "sakit" ? `<div style="margin-bottom:6px">${chip(e.status)} <span class="small muted">dari admin</span></div>` : "";
    return `${admin}<div class="row" style="justify-content:flex-end">
      ${e.state === "open" ? `<button class="primary" data-kind="hadir" data-ev="${esc(e.id)}">Hadir</button>` : `<span class="chip upcoming">${STATE[e.state]}</span>`}
      <button data-kind="izin" data-ev="${esc(e.id)}">Izin/ALP</button>
      <button data-kind="sakit" data-ev="${esc(e.id)}">Sakit</button></div>`;
  };
  const card = (e) => `
    <div class="card event">
      <div>
        <h3>${esc(e.title)}</h3>
        <div class="meta">${e.location ? esc(e.location) + " · " : ""}Absen ${fmt(e.opensAt)} – ${fmtTime(e.closesAt)}${new Date(e.opensAt).toDateString() !== new Date(e.closesAt).toDateString() ? " (" + fmt(e.closesAt) + ")" : ""}</div>
        ${e.description ? `<div class="small" style="margin-top:6px">${esc(e.description)}</div>` : ""}
      </div>
      <div style="text-align:right">
        ${actions(e)}
        ${e.photo ? `<div><a href="#" class="small" data-photo="${esc(e.id)}">Lihat foto</a></div>` : ""}
      </div>
    </div>`;
  const total = closed.length;
  const hadir = closed.filter((e) => e.status === "hadir").length;
  app.innerHTML = `
    <h1>Halo, ${esc(me.member.name)}</h1>
    <h2>Absensi dibuka</h2>
    ${open.length ? open.map(card).join("") : `<p class="muted">Tidak ada absensi yang sedang dibuka.</p>`}
    ${upcoming.length ? `<h2>Akan datang</h2><p class="small muted" style="margin-top:-4px">Izin/ALP dan sakit sudah bisa dikirim sebelum absensi dibuka.</p>${upcoming.map(card).join("")}` : ""}
    <h2>Riwayat ${total ? `<span class="muted small">· hadir ${hadir} dari ${total} kegiatan</span>` : ""}</h2>
    ${closed.length ? closed.map(card).join("") : `<p class="muted">Belum ada riwayat.</p>`}`;
  app.querySelectorAll("[data-kind]").forEach((b) => (b.onclick = () => {
    if (b.dataset.change && !confirm(`Ubah dari Hadir menjadi ${LABEL[b.dataset.kind]}? Setelah dikirim, ${LABEL[b.dataset.kind]} tidak bisa diubah lagi.`)) return;
    checkinDialog(data.events.find((e) => e.id === b.dataset.ev), b.dataset.kind);
  }));
  app.querySelectorAll("[data-photo]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); showPhoto(`/api/photo/${encodeURIComponent(a.dataset.photo)}/${encodeURIComponent(me.member.id)}`); }));
}

let stream = null;
let facing = "user";
function stopCamera() { stream?.getTracks().forEach((t) => t.stop()); stream = null; }

async function startCamera() {
  stopCamera();
  const video = $("#video");
  if (!video) return;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
    video.srcObject = stream;
    await video.play();
    $("#camMsg").textContent = "";
    $("#snap").disabled = false;
  } catch (err) {
    $("#camMsg").innerHTML = `Kamera tidak bisa dibuka. Izinkan akses kamera untuk situs ini di pengaturan browser, lalu coba lagi.${$("#pick") ? " Atau pilih foto dari galeri." : ""}<br><span class="muted small">${esc(err.name || err.message)}</span>`;
  }
}

function checkinDialog(ev, kind = "hadir") {
  let photo = null;
  const isHadir = kind === "hadir";
  const intro = isHadir
    ? "Ambil foto langsung sebagai bukti kehadiran."
    : kind === "sakit"
      ? "Kirim foto bukti sakit, misalnya surat dokter atau foto kondisi Anda. Boleh ambil foto atau pilih dari galeri."
      : "Kirim foto bukti izin/ALP, misalnya surat izin atau tangkapan layar. Boleh ambil foto atau pilih dari galeri.";
  openModal(`
    <h3>${LABEL[kind]}: ${esc(ev.title)}</h3>
    <p class="small muted" style="margin:0 0 10px">${intro} Nama, kegiatan, status, dan waktu akan tercetak di foto.${isHadir ? "" : " <b>Setelah dikirim, tidak bisa diubah lagi.</b>"}</p>
    <div class="cam" id="cam"><video id="video" playsinline muted></video></div>
    <p id="camMsg" class="small center" style="color:var(--alpa)"></p>
    <label for="note" style="margin-top:4px">Keterangan (opsional)</label>
    <input id="note" maxlength="300" placeholder="${isHadir ? "mis. datang terlambat karena hujan" : kind === "sakit" ? "mis. demam, istirahat 2 hari" : "mis. acara keluarga"}">
    <div class="row" style="justify-content:space-between;margin-top:10px">
      <div class="row">
        <button id="flip" type="button">Balik kamera</button>
        ${isHadir ? "" : `<button id="pickBtn" type="button">Pilih dari galeri</button><input id="pick" type="file" accept="image/*" hidden>`}
      </div>
      <div class="row">
        <button id="retake" type="button" hidden>Ulangi</button>
        <button id="snap" class="primary" type="button" disabled>Ambil foto</button>
        <button id="send" class="primary" type="button" hidden>Kirim ${LABEL[kind]}</button>
      </div>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:8px"><button type="button" onclick="closeModal()">Batal</button></div>`);

  const showResult = (dataUrl) => {
    photo = dataUrl;
    stopCamera();
    $("#cam").innerHTML = `<img src="${photo}" alt="Foto bukti">`;
    $("#camMsg").textContent = "";
    $("#snap").hidden = true; $("#send").hidden = false; $("#retake").hidden = false; $("#flip").disabled = true;
  };
  if (navigator.mediaDevices?.getUserMedia) startCamera();
  else $("#camMsg").textContent = isHadir ? "Browser ini tidak mendukung kamera. Buka di Chrome atau Safari terbaru." : "Kamera tidak tersedia. Pilih foto dari galeri.";

  $("#flip").onclick = () => { facing = facing === "user" ? "environment" : "user"; if (!photo) startCamera(); };
  $("#snap").onclick = () => {
    const video = $("#video");
    if (!video?.videoWidth) return;
    showResult(stamp(video, video.videoWidth, video.videoHeight, facing === "user", ev, kind));
  };
  if (!isHadir) {
    $("#pickBtn").onclick = () => $("#pick").click();
    $("#pick").onchange = () => {
      const file = $("#pick").files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { showResult(stamp(img, img.naturalWidth, img.naturalHeight, false, ev, kind)); URL.revokeObjectURL(url); };
      img.onerror = () => toast("File tersebut bukan gambar yang bisa dibuka", true);
      img.src = url;
    };
  }
  $("#retake").onclick = () => {
    photo = null;
    $("#cam").innerHTML = `<video id="video" playsinline muted></video>`;
    $("#snap").hidden = false; $("#snap").disabled = true; $("#send").hidden = true; $("#retake").hidden = true; $("#flip").disabled = false;
    if (navigator.mediaDevices?.getUserMedia) startCamera();
  };
  $("#send").onclick = async () => {
    const btn = $("#send"); btn.disabled = true; btn.textContent = "Mengirim…";
    try {
      const r = await api("/api/checkin", { method: "POST", body: { eventId: ev.id, photo, note: $("#note").value, status: kind } });
      closeModal();
      toast(`${LABEL[kind]} tercatat pukul ${fmtTime(r.at)}`);
      renderMember();
    } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = `Kirim ${LABEL[kind]}`; }
  };
}

// Draws a camera frame or picked image, shrinks it, and stamps name, event, status and time on it.
function stamp(source, sw, sh, mirror, ev, kind) {
  const max = 1280;
  const scale = Math.min(1, max / Math.max(sw, sh));
  const w = Math.round(sw * scale), h = Math.round(sh * scale);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  if (mirror) { g.translate(w, 0); g.scale(-1, 1); }
  g.drawImage(source, 0, 0, w, h);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const fs = Math.max(14, Math.round(w / 34));
  const lines = [`${me.member.name} (${me.member.code})`, `${LABEL[kind]} · ${ev.title}`, new Date().toLocaleString("id-ID", { dateStyle: "full", timeStyle: "medium" })];
  const pad = fs * 0.6, boxH = lines.length * fs * 1.3 + pad * 2;
  g.fillStyle = "rgba(0,0,0,.55)";
  g.fillRect(0, h - boxH, w, boxH);
  g.fillStyle = "#fff";
  g.font = `600 ${fs}px system-ui, sans-serif`;
  g.textBaseline = "top";
  lines.forEach((t, i) => g.fillText(t, pad, h - boxH + pad + i * fs * 1.3, w - pad * 2));
  return c.toDataURL("image/jpeg", 0.8);
}

function showPhoto(src, caption = "") {
  openModal(`${caption ? `<h3>${esc(caption)}</h3>` : ""}<img src="${esc(src)}" style="width:100%;border-radius:10px" alt="Foto bukti"><div class="row" style="justify-content:flex-end;margin-top:10px"><a class="btn" href="${esc(src)}" target="_blank" rel="noopener">Buka ukuran penuh</a><button onclick="closeModal()">Tutup</button></div>`);
}

// ---------- admin ----------
let adminTab = "events";
function renderAdmin() {
  setHeader();
  app.innerHTML = `
    <div class="tabs">
      <button data-tab="events">Kegiatan</button>
      <button data-tab="members">Anggota</button>
      <button data-tab="recap">Rekap</button>
    </div>
    <div id="pane"></div>`;
  app.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { adminTab = b.dataset.tab; renderAdmin(); }));
  app.querySelector(`[data-tab="${adminTab}"]`).classList.add("on");
  ({ events: adminEvents, members: adminMembers, recap: adminRecap })[adminTab]();
}

async function adminEvents() {
  const pane = $("#pane");
  pane.innerHTML = `<p class="muted">Memuat…</p>`;
  const data = await api("/api/admin/events");
  pane.innerHTML = `
    <div class="row" style="justify-content:space-between"><h1 style="margin:0">Kegiatan</h1><button class="primary" id="newEv">+ Buat kegiatan</button></div>
    ${data.totalMembers === 0 ? `<p class="note" style="margin-top:12px">Belum ada anggota. Tambahkan dulu di tab <b>Anggota</b>.</p>` : ""}
    <div style="margin-top:12px">${data.events.length ? data.events.map((e) => `
      <div class="card event clickable" data-ev="${esc(e.id)}">
        <div style="flex:1">
          <h3>${esc(e.title)} <span class="chip ${e.state}">${STATE[e.state]}</span></h3>
          <div class="meta">${e.location ? esc(e.location) + " · " : ""}${fmt(e.opensAt)} – ${fmt(e.closesAt)}</div>
          <div class="bar"><i style="width:${data.totalMembers ? Math.round((e.hadir / data.totalMembers) * 100) : 0}%"></i></div>
        </div>
        <div style="text-align:right;min-width:90px"><b style="font-size:20px">${e.hadir}</b><span class="muted">/${data.totalMembers}</span><div class="small muted">hadir${e.excused ? ` · ${e.excused} izin/ALP/sakit` : ""}</div></div>
      </div>`).join("") : `<p class="muted">Belum ada kegiatan.</p>`}</div>`;
  $("#newEv").onclick = () => eventDialog();
  pane.querySelectorAll("[data-ev]").forEach((c) => (c.onclick = () => adminRoster(c.dataset.ev)));
}

function eventDialog(ev) {
  const now = new Date(); now.setMinutes(0, 0, 0); now.setHours(now.getHours() + 1);
  const opens = ev ? new Date(ev.opensAt) : now;
  const closes = ev ? new Date(ev.closesAt) : new Date(now.getTime() + 2 * 3600_000);
  openModal(`<h3>${ev ? "Ubah" : "Buat"} kegiatan</h3>
    <form id="evForm">
      <label>Nama kegiatan</label><input id="t" required maxlength="150" value="${esc(ev?.title)}" placeholder="mis. Rapat Rutin Desember">
      <label>Lokasi (opsional)</label><input id="l" maxlength="200" value="${esc(ev?.location)}">
      <div class="grid2">
        <div><label>Absensi dibuka</label><input id="o" type="datetime-local" required value="${toLocalInput(opens)}"></div>
        <div><label>Absensi ditutup</label><input id="c" type="datetime-local" required value="${toLocalInput(closes)}"></div>
      </div>
      <label>Keterangan (opsional)</label><input id="d" maxlength="1000" value="${esc(ev?.description)}">
      <p class="small muted">Anggota hanya bisa absen di antara waktu buka dan tutup. Waktu mengikuti zona waktu perangkat Anda.</p>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button type="button" onclick="closeModal()">Batal</button><button class="primary">Simpan</button></div>
    </form>`);
  $("#evForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = { title: $("#t").value, location: $("#l").value, description: $("#d").value, opensAt: new Date($("#o").value).toISOString(), closesAt: new Date($("#c").value).toISOString() };
    try {
      const r = await api(ev ? `/api/admin/events/${ev.id}` : "/api/admin/events", { method: ev ? "PATCH" : "POST", body });
      closeModal(); toast("Kegiatan disimpan");
      ev ? adminRoster(r.event.id) : adminEvents();
    } catch (err) { toast(err.message, true); }
  };
}

async function adminRoster(id, filter = "all") {
  const pane = $("#pane");
  pane.innerHTML = `<p class="muted">Memuat…</p>`;
  const { event: ev, rows } = await api(`/api/admin/events/${encodeURIComponent(id)}`);
  const count = (s) => rows.filter((r) => r.status === s).length;
  const shown = filter === "all" ? rows : rows.filter((r) => r.status === filter);
  const photoUrl = (r) => `/api/photo/${encodeURIComponent(ev.id)}/${encodeURIComponent(r.id)}`;
  pane.innerHTML = `
    <div class="row noprint" style="justify-content:space-between">
      <button id="back">← Semua kegiatan</button>
      <div class="row"><button id="edit">Ubah</button><button id="csv">Unduh CSV</button><button onclick="print()">Cetak</button><button class="danger" id="del">Hapus</button></div>
    </div>
    <h1>${esc(ev.title)} <span class="chip ${ev.state}">${STATE[ev.state]}</span></h1>
    <p class="muted small" style="margin-top:-8px">${ev.location ? esc(ev.location) + " · " : ""}${fmt(ev.opensAt)} – ${fmt(ev.closesAt)}</p>
    <div class="stats">
      <div class="stat"><b>${count("hadir")}</b><span>Hadir</span></div>
      <div class="stat"><b>${count("izin")}</b><span>Izin/ALP</span></div>
      <div class="stat"><b>${count("sakit")}</b><span>Sakit</span></div>
      <div class="stat"><b>${count(ev.state === "closed" ? "alpa" : "belum")}</b><span>${ev.state === "closed" ? "Alpa" : "Belum absen"}</span></div>
    </div>
    <div class="row noprint" style="margin-bottom:10px">
      <select id="filter" style="width:auto">
        ${["all", "hadir", "izin", "sakit", "belum", "alpa"].map((s) => `<option value="${s}" ${s === filter ? "selected" : ""}>${s === "all" ? "Semua status" : LABEL[s]}</option>`).join("")}
      </select>
      <select id="unit" style="width:auto">
        <option value="">Semua grup/elemen</option>
        ${[...new Set(rows.map((r) => r.unit).filter(Boolean))].sort((a, b) => a.localeCompare(b, "id", { numeric: true })).map((u) => `<option>${esc(u)}</option>`).join("")}
      </select>
      <input id="q" placeholder="Cari nama / kode" style="max-width:240px">
      <button id="copyMissing">Salin daftar yang belum absen</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Kode</th><th>Nama</th><th>Status</th><th>Waktu</th><th>Foto</th><th class="noprint">Ubah status (admin)</th></tr></thead>
      <tbody>${shown.map((r) => `
        <tr data-name="${esc((r.name + " " + r.code).toLowerCase())}" data-unit="${esc(r.unit)}">
          <td>${esc(r.code)}</td>
          <td>${esc(r.name)}${r.unit ? `<div class="small muted">${esc(r.unit)}</div>` : ""}${r.note ? `<div class="small muted">Ket: ${esc(r.note)}</div>` : ""}${r.memberNote ? `<div class="small muted">Ket. anggota: ${esc(r.memberNote)}</div>` : ""}</td>
          <td>${chip(r.status)}${r.byAdmin
            ? `<div class="small muted">diubah admin${r.sentByMember ? ` · anggota mengirim ${LABEL[r.sent]}` : ""}</div>`
            : r.byMember ? `<div class="small muted">dikirim anggota${r.prevHadirAt ? ` · sebelumnya Hadir pukul ${fmtTime(r.prevHadirAt)}` : ""}</div>` : ""}</td>
          <td class="small">${r.at ? fmtTime(r.at) : "–"}</td>
          <td>${r.photo ? `<img class="thumb" loading="lazy" src="${photoUrl(r)}" data-big="${esc(r.id)}" alt="">` : ""}</td>
          <td class="noprint"><select data-ex="${esc(r.id)}" style="width:auto;padding:6px">
            <option value="">Otomatis (${LABEL[r.sent]}${r.sentByMember ? ", kiriman anggota" : ""})</option>
            ${["hadir", "izin", "sakit", "alpa"].map((s) => `<option value="${s}" ${r.adminStatus === s ? "selected" : ""}>${LABEL[s]}</option>`).join("")}
          </select></td>
        </tr>`).join("")}</tbody>
    </table></div>`;
  $("#back").onclick = adminEvents;
  $("#edit").onclick = () => eventDialog(ev);
  $("#filter").onchange = (e) => adminRoster(id, e.target.value);
  const applyFilter = () => {
    const q = $("#q").value.toLowerCase(), u = $("#unit").value;
    pane.querySelectorAll("tbody tr").forEach((tr) => (tr.hidden = !tr.dataset.name.includes(q) || (u && tr.dataset.unit !== u)));
  };
  $("#q").oninput = applyFilter;
  $("#unit").onchange = applyFilter;
  $("#copyMissing").onclick = async () => {
    const u = $("#unit").value;
    const missing = rows.filter((r) => (r.status === "belum" || r.status === "alpa") && (!u || r.unit === u));
    if (!missing.length) return toast("Semua sudah absen 🎉");
    const groups = {};
    missing.forEach((r) => (groups[r.unit || "Lainnya"] ||= []).push(r));
    const text = [`Belum absen — ${ev.title} (${missing.length} orang)`, ...Object.keys(groups).sort((a, b) => a.localeCompare(b, "id", { numeric: true }))
      .map((g) => `\n${g}\n` + groups[g].map((r, i) => `${i + 1}. ${r.name} (${r.code})`).join("\n"))].join("\n");
    try { await navigator.clipboard.writeText(text); toast(`${missing.length} nama disalin, tinggal tempel di WhatsApp`); }
    catch { openModal(`<h3>Belum absen</h3><textarea style="min-height:50vh">${esc(text)}</textarea><div class="row" style="justify-content:flex-end;margin-top:10px"><button onclick="closeModal()">Tutup</button></div>`); }
  };
  $("#del").onclick = async () => {
    if (!confirm(`Hapus kegiatan "${ev.title}" beserta semua absensi dan fotonya? Tindakan ini tidak bisa dibatalkan.`)) return;
    try { await api(`/api/admin/events/${ev.id}`, { method: "DELETE" }); toast("Kegiatan dihapus"); adminEvents(); } catch (err) { toast(err.message, true); }
  };
  $("#csv").onclick = () => download(`absensi-${ev.title.replace(/[^\w-]+/g, "_")}.csv`,
    toCsv([["Kode", "Nama", "Email", "Unit", "Status", "Waktu absen", "Keterangan"], ...rows.map((r) => [r.code, r.name, r.email, r.unit, LABEL[r.status], r.at ? new Date(r.at).toLocaleString("id-ID") : "", r.note])]));
  pane.querySelectorAll("[data-big]").forEach((img) => (img.onclick = () => {
    const r = rows.find((x) => x.id === img.dataset.big);
    showPhoto(img.src, `${r.name} · ${fmtTime(r.at)}`);
  }));
  pane.querySelectorAll("[data-ex]").forEach((sel) => (sel.onchange = async () => {
    let note = "";
    if (sel.value) {
      const typed = prompt(`Ubah status menjadi ${LABEL[sel.value]}. Keterangan (opsional):`);
      if (typed === null) { adminRoster(id, filter); return; } // dibatalkan
      note = typed;
    }
    try { await api(`/api/admin/events/${ev.id}/excuse`, { method: "POST", body: { memberId: sel.dataset.ex, status: sel.value || null, note } }); toast("Status disimpan"); adminRoster(id, filter); }
    catch (err) { toast(err.message, true); }
  }));
}

async function adminMembers() {
  const pane = $("#pane");
  pane.innerHTML = `<p class="muted">Memuat…</p>`;
  const { members } = await api("/api/admin/members");
  pane.innerHTML = `
    <div class="row" style="justify-content:space-between"><h1 style="margin:0">Anggota <span class="muted">(${members.length})</span></h1><button class="primary" id="add">+ Tambah anggota</button></div>
    <input id="q" placeholder="Cari nama / kode / email" style="margin:12px 0;max-width:320px">
    <div class="table-wrap"><table>
      <thead><tr><th>Kode</th><th>Nama</th><th>Email (untuk SSO)</th><th>Unit</th><th></th></tr></thead>
      <tbody>${members.map((m) => `
        <tr data-name="${esc((m.name + " " + m.code + " " + m.email).toLowerCase())}">
          <td>${esc(m.code)}</td><td>${esc(m.name)}</td><td class="small">${esc(m.email) || '<span class="muted">–</span>'}</td><td class="small">${esc(m.unit)}</td>
          <td style="white-space:nowrap;text-align:right"><button data-edit="${esc(m.id)}">Ubah</button> <button data-reset="${esc(m.id)}">Reset PIN</button> <button class="danger" data-del="${esc(m.id)}">Hapus</button></td>
        </tr>`).join("") || `<tr><td colspan="5" class="muted center">Belum ada anggota.</td></tr>`}</tbody>
    </table></div>`;
  $("#add").onclick = addMembersDialog;
  $("#q").oninput = (e) => {
    const q = e.target.value.toLowerCase();
    pane.querySelectorAll("tbody tr[data-name]").forEach((tr) => (tr.hidden = !tr.dataset.name.includes(q)));
  };
  const byId = (id) => members.find((m) => m.id === id);
  pane.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => editMemberDialog(byId(b.dataset.edit))));
  pane.querySelectorAll("[data-reset]").forEach((b) => (b.onclick = async () => {
    const m = byId(b.dataset.reset);
    if (!confirm(`Kembalikan PIN ${m.name} ke PIN awal? PIN yang sekarang tidak berlaku lagi.`)) return;
    try { const r = await api(`/api/admin/members/${m.id}/reset-pin`, { method: "POST" }); showPins([{ ...m, pin: r.pin }]); } catch (err) { toast(err.message, true); }
  }));
  pane.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    const m = byId(b.dataset.del);
    if (!confirm(`Hapus ${m.name} (${m.code})? Riwayat absensi dan fotonya ikut terhapus.`)) return;
    try { await api(`/api/admin/members/${m.id}`, { method: "DELETE" }); toast("Anggota dihapus"); adminMembers(); } catch (err) { toast(err.message, true); }
  }));
}

function addMembersDialog() {
  openModal(`<h3>Tambah anggota</h3>
    <p class="small muted">Satu anggota per baris. Format: <b>Nama; Email; Unit; Kode</b> — hanya Nama yang wajib. Bisa juga tempel langsung dari Excel (kolom Nama, Email, Unit, Kode). Kode kosong akan dibuat otomatis (A001, A002, …). Email diisi agar nanti bisa login dengan Truth SSO.</p>
    <textarea id="lines" placeholder="Budi Santoso; budi@contoh.id; Divisi A&#10;Siti Aminah; siti@contoh.id&#10;Andi"></textarea>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button type="button" onclick="closeModal()">Batal</button><button class="primary" id="go">Tambahkan</button></div>`);
  $("#go").onclick = async () => {
    const members = $("#lines").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      .filter((l) => !/^nama([;\t,]|$)/i.test(l))
      .map((l) => { const [name, email, unit, code] = l.split(/\t|;/).map((s) => s.trim()); return { name, email, unit, code }; });
    if (!members.length) return toast("Isi minimal satu nama", true);
    $("#go").disabled = true; $("#go").textContent = `Menambahkan ${members.length}…`;
    try { const r = await api("/api/admin/members", { method: "POST", body: { members } }); showPins(r.created); adminMembers(); }
    catch (err) { toast(err.message, true); $("#go").disabled = false; $("#go").textContent = "Tambahkan"; }
  };
}

function showPins(list) {
  const csv = toCsv([["Kode", "Nama", "Email", "Unit", "PIN"], ...list.map((m) => [m.code, m.name, m.email, m.unit, m.pin])]);
  openModal(`<h3>Kode &amp; PIN anggota</h3>
    <p class="note">PIN awal = No Serdik 3 angka + 001 (mis. 130 → 130001, 031 → 031001). Minta setiap anggota segera mengganti PIN lewat tombol <b>Ganti PIN</b> setelah masuk pertama kali. Reset PIN mengembalikan ke PIN awal ini.</p>
    <div class="table-wrap" style="max-height:45vh;margin-top:10px"><table class="pinlist"><thead><tr><th>Kode</th><th>Nama</th><th>PIN</th></tr></thead>
    <tbody>${list.map((m) => `<tr><td>${esc(m.code)}</td><td style="font-family:inherit">${esc(m.name)}</td><td><b>${esc(m.pin)}</b></td></tr>`).join("")}</tbody></table></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button id="dl" class="primary">Unduh CSV</button><button onclick="closeModal()">Selesai</button></div>`);
  $("#dl").onclick = () => download(`pin-anggota-${new Date().toISOString().slice(0, 10)}.csv`, csv);
}

function editMemberDialog(m) {
  openModal(`<h3>Ubah anggota</h3>
    <form id="mf">
      <label>Nama</label><input id="n" required value="${esc(m.name)}">
      <div class="grid2"><div><label>Kode</label><input id="k" required value="${esc(m.code)}"></div><div><label>Unit</label><input id="u" value="${esc(m.unit)}"></div></div>
      <label>Email (sama dengan email di Truth SSO)</label><input id="e" type="email" value="${esc(m.email)}">
      <div class="row" style="justify-content:flex-end;margin-top:16px"><button type="button" onclick="closeModal()">Batal</button><button class="primary">Simpan</button></div>
    </form>`);
  $("#mf").onsubmit = async (ev) => {
    ev.preventDefault();
    try { await api(`/api/admin/members/${m.id}`, { method: "PATCH", body: { name: $("#n").value, code: $("#k").value, unit: $("#u").value, email: $("#e").value } }); closeModal(); toast("Disimpan"); adminMembers(); }
    catch (err) { toast(err.message, true); }
  };
}

async function adminRecap() {
  const pane = $("#pane");
  pane.innerHTML = `<p class="muted">Memuat…</p>`;
  const { events, rows } = await api("/api/admin/recap");
  const pct = (r) => (events ? Math.round((r.hadir / events) * 100) : 0);
  let sortKey = "code";
  const draw = () => {
    const sorted = [...rows].sort((a, b) => sortKey === "pct" ? pct(a) - pct(b) : String(a[sortKey]).localeCompare(String(b[sortKey]), "id", { numeric: true }));
    pane.innerHTML = `
      <div class="row noprint" style="justify-content:space-between"><h1 style="margin:0">Rekap kehadiran</h1>
        <div class="row"><a class="btn primary" href="/api/admin/export.csv">Unduh rekap lengkap (CSV)</a><button onclick="print()">Cetak</button></div></div>
      <p class="muted small">${events} kegiatan yang sudah dibuka. Urutkan:
        <a href="#" data-sort="code">kode</a> · <a href="#" data-sort="name">nama</a> · <a href="#" data-sort="pct">kehadiran terendah</a></p>
      <div class="table-wrap"><table>
        <thead><tr><th>Kode</th><th>Nama</th><th class="num">Hadir</th><th class="num">Izin/ALP</th><th class="num">Sakit</th><th class="num">Alpa</th><th class="num">%</th></tr></thead>
        <tbody>${sorted.map((r) => `<tr><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td class="num">${r.hadir}</td><td class="num">${r.izin}</td><td class="num">${r.sakit}</td><td class="num">${r.alpa}</td><td class="num"><b>${pct(r)}%</b></td></tr>`).join("")}</tbody>
      </table></div>`;
    pane.querySelectorAll("[data-sort]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); sortKey = a.dataset.sort; draw(); }));
  };
  draw();
}

// Reload when a newer version is deployed (checked when the tab becomes visible again),
// so members never use an old screen. Skipped while a dialog is open.
let appTag = null;
async function checkUpdate() {
  try {
    const r = await fetch("/app.js", { method: "HEAD", cache: "no-store" });
    const tag = r.headers.get("etag") || r.headers.get("last-modified");
    if (!tag) return;
    if (appTag && tag !== appTag && !modal.open) location.reload();
    appTag = tag;
  } catch {}
}
checkUpdate();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkUpdate(); });
setInterval(checkUpdate, 5 * 60_000);

window.closeModal = closeModal;
boot();
