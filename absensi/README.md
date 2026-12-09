# Absensi Densus 82

Aplikasi web absensi per kegiatan. Setiap anggota masuk dengan akunnya sendiri dan absen
dengan **foto langsung dari kamera** (tidak bisa pilih dari galeri). Nama, kegiatan dan
waktu tercetak di foto, dan waktu absen dicatat oleh server.

- **Anggota**: masuk dengan kode anggota + PIN 6 angka (atau Truth SSO setelah diaktifkan),
  absen di kegiatan yang sedang dibuka, melihat riwayat, mengganti PIN.
- **Admin** (`/#admin`): menambah anggota (bisa tempel 82 nama sekaligus dari Excel; kode = No Serdik, PIN awal = No Serdik + 001), membuat
  kegiatan dengan jam buka/tutup absensi, melihat siapa yang hadir beserta fotonya, menandai
  izin/sakit, rekap persentase kehadiran, unduh CSV, cetak.

Teknologi: halaman statis (`public/`) + Netlify Functions (`netlify/functions/`) +
Netlify Blobs untuk data dan foto. Tidak perlu database terpisah.

## Deploy ke Netlify (sekali saja)

1. Di Netlify buka project **absensi-densus-82** → *Project configuration* →
   *Build & deploy* → *Link repository* → pilih GitHub `atra10/GROWCH`.
2. Isi:
   - **Branch to deploy**: branch tempat folder ini berada
   - **Base directory**: `absensi`
   - Build command: kosong · Publish directory: `public` · Functions directory: `netlify/functions`
3. Variabel lingkungan (*Environment variables*), sudah diatur:
   - `ADMIN_PASSWORD` – kata sandi masuk admin
   - `SESSION_SECRET` – kunci acak minimal 32 karakter (jangan dibagikan)
4. Pastikan *Visitor access* tidak memakai Netlify team login, agar anggota bisa membuka situs.

## Langkah pertama setelah online

1. Buka `https://<situs>/#admin`, masuk dengan `ADMIN_PASSWORD`.
2. Tab **Anggota** → *Tambah anggota* → tempel daftar: `Nama; Email; Unit; Kode`
   (cukup nama saja juga boleh). Unduh CSV berisi kode + PIN, bagikan ke tiap anggota secara pribadi.
3. Tab **Kegiatan** → *Buat kegiatan*, atur jam buka dan tutup absensi.
4. Anggota membuka situs di HP, masuk, tekan **Absen sekarang**, ambil foto, kirim.

## Menghubungkan Truth SSO

Login SSO sudah disiapkan dan memakai standar OpenID Connect (OIDC). Minta tim pengelola
Truth SSO mendaftarkan aplikasi baru (confidential client, *authorization code flow*) dengan:

- **Redirect URI**: `https://<situs>/api/sso/callback`
- Scope: `openid email profile`

Lalu isi variabel lingkungan di Netlify dan deploy ulang:

| Variabel | Isi |
| --- | --- |
| `OIDC_ISSUER` | URL issuer Truth SSO (yang punya `/.well-known/openid-configuration`) |
| `OIDC_CLIENT_ID` | Client ID dari tim SSO |
| `OIDC_CLIENT_SECRET` | Client Secret dari tim SSO |
| `OIDC_MATCH_CLAIM` | opsional, default `email` |

Tombol **Masuk dengan Truth SSO** muncul otomatis. Anggota dicocokkan lewat **email** yang
diisi admin di data anggota, jadi pastikan email tiap anggota sama dengan email di Truth SSO.
Login kode + PIN tetap bisa dipakai sebagai cadangan.

Jika Truth SSO ternyata memakai SAML (bukan OIDC), integrasinya perlu ditambah terpisah.
