# WARP Engine untuk OpenCode-Unlimited

Tanggal: 2026-12-01
Status: Draft untuk review operator

## 1. Latar belakang

OpenCode-Unlimited sekarang bisa memutar identitas, membersihkan baris limit, dan mengelola proxy pool, tetapi lever yang benar-benar mengembalikan kuota adalah **perubahan blok egress**. Implementasi `warp rotate` yang ada hanya `warp-cli disconnect && connect` dengan registrasi WARP yang sama; Cloudflare mengembalikan alamat yang sama, jadi rotasi tidak pernah mengubah blok.

Di mesin operator, setup yang benar-benar bekerja adalah `wgcf` (registrasi akun WARP baru) + `wireproxy` (SOCKS5 lokal) dari `~/.9router-warp`, dengan bridge OpenCode-Unlimited di `127.0.0.1:8899` menunjuk ke `socks5://127.0.0.1:51001`. Service `warp-rotator` masih aktif, tetapi pemicunya adalah 429 di database 9Router yang sudah tidak dipakai, sehingga rotasi tidak pernah terjadi.

Log rotator lama menunjukkan 1.738 rotasi menghasilkan hanya 51 blok berbeda, dan empat blok mendominasi hampir semua waktu. Karena itu "dapat IP baru" tidak bisa dijamin hanya dengan satu registrasi; harus ada verifikasi blok dan retry.

## 2. Tujuan

1. `warp rotate` **dijamin berakhir di blok kuota yang berbeda** dari blok sebelumnya, atau gagal dengan jujur tanpa merusak rute yang sedang jalan.
2. Rotasi otomatis saat limit terdeteksi tetap berjalan lewat watcher yang sudah ada.
3. Satu pemilik rotasi: service `warp-rotator` lama dihentikan dan digantikan engine ini.
4. Migrasi dari setup lama aman: backup, service lama mati, bridge diarahkan ke port baru, rollback terdokumentasi.

## 3. Non-tujuan

- Tidak mengubah session re-id, db-tools, identity, atau plugin shield.
- Tidak mengimplementasikan engine `wgcf` untuk Windows/macOS; platform itu tetap memakai backend `warp-cli`.
- Tidak memakai 51 akun lama di `~/.9router-warp/accounts` sebagai pool rotasi.
- Tidak membersihkan artefak `tjk-warp`/`tjk-hop-warp`/`opencode-hop`.
- Tidak mengejar parity penuh di `bin/opencode-unlimited.ps1`; engine baru hanya di CLI Node.

## 4. Keputusan yang sudah diambil

| Keputusan | Nilai |
|---|---|
| Repo kerja | Copy workspace, setelah port perubahan live di CLI Node (`lib/watcher.js`, perintah `watch`, autostart, fallback mode system). `bin/opencode-unlimited.ps1` tidak diubah. |
| Engine utama | `wgcf` + `wireproxy`; `warp-cli` sebagai fallback |
| Pemicu | Watcher otomatis + `warp rotate` manual |
| Port tunnel | `51888` (port baru) |
| Service lama | Dimatikan dan di-disable saat migrasi |
| Definisi sukses | Blok kuota berubah (`/32` IPv4, `/64` IPv6), bukan sekadar string IP berbeda |

## 5. Arsitektur

### 5.1 Alur data

```
opencode service
  -> HTTPS_PROXY=http://127.0.0.1:8899   (lib/proxy-bridge.js, tidak berubah)
  -> socks5://127.0.0.1:51888            (wireproxy, engine baru)
  -> WARP
  -> internet
```

Bridge tidak diubah. Rotasi hanya mengganti isi tunnel di port `51888`; environment service dan bridge tetap.

### 5.2 Komponen baru: `lib/warp-engine.js`

Modul tunggal dengan dependency injection agar bisa dites tanpa jaringan.

Fungsi yang diekspor:

- `resolveBinaries(options)` — urutan pencarian:
  1. `OPENCODE_UNLIMITED_WGCF` / `OPENCODE_UNLIMITED_WIREPROXY`
  2. `~/.local/share/opencode-unlimited/warp/bin/`
  3. `~/.9router-warp/bin/`
  4. `PATH`
- `ensureDirs(paths)` — buat direktori state dengan permission `700`.
- `register(options)` — jalankan `wgcf register --accept-tos --config <account>`, timeout 60 detik, deteksi 429. Setiap percobaan memakai path akun baru sehingga tidak menimpa akun berjalan.
- `generateProfile(options)` — jalankan `wgcf generate --config <account> --profile <profile>`, timeout 30 detik.
- `buildTunnelConfig(profileText, options)` — parser murni:
  - Kumpulkan semua nilai `Address` dari profile, baik yang dipisah koma maupun yang tersebar di beberapa baris.
  - Klasifikasi tiap alamat sebagai IPv4 atau IPv6.
  - Hasil: **satu** baris `Address = <v4>, <v6>` (dipisah koma). wireproxy hanya membaca nilai pertama dari key duplikat, jadi dua baris `Address` akan kehilangan salah satu keluarga alamat.
  - Tidak boleh ada fallback alamat hardcoded.
  - Field wajib (`PrivateKey`, `PublicKey`, `Endpoint`, minimal satu `Address`) yang hilang menghasilkan error, bukan config setengah jadi.
  - Default tetap: `DNS = 1.1.1.1, 1.0.0.1` (pakai nilai profile bila ada), `MTU = 1280`, `AllowedIPs = 0.0.0.0/0, ::/0`, `[Socks5] BindAddress = 127.0.0.1:51888`.
- `validateAccount(options)` — akun dianggap valid bila file ada, memuat `private_key` dan `access_token`, dan tunnel yang dibangun darinya lolos health check. Selain itu, register baru.
- `startTunnel(config, options)` — spawn `wireproxy --config <file>`, tulis PID, tunggu port siap.
- `stopTunnel(options)` — SIGTERM, tunggu, SIGKILL bila perlu, hapus PID hanya bila process memang milik engine.
- `tunnelHealth(options)` — probe trace lewat SOCKS, timeout 10 detik.
- `sampleBlock(proxyUrl, options)` — 3 sampel `https://cloudflare.com/cdn-cgi/trace` jarak 1 detik, kembalikan `{ ip, block, stable, samples }`.
- `rotateUntilNewBlock(options)` — kontrak rotasi (Bagian 6).
- `ensure(options)` — idempotent: pastikan tunnel hidup; bridge dan environment service dipasang oleh `cmdWarpEnsure` setelahnya.
- `collectStatus(options)` / `collectDoctor(options)` — data terstruktur untuk CLI.

State machine rotasi harus bisa disuntik fungsi palsu (`register`, `startTunnel`, `tunnelHealth`, `sampleBlock`, `stopTunnel`) untuk test.

### 5.3 Perubahan CLI: `bin/opencode-unlimited`

`cmdWarp` menjadi backend-aware:

| Perintah | Perilaku |
|---|---|
| `warp on` | Start tunnel + bridge dari state terakhir. Bila belum ada akun valid, register sekali. Tidak rotasi bila akun sudah ada. Idempotent. |
| `warp off` | Stop tunnel + bridge, hapus env proxy, egress langsung. Akun dan state tetap. |
| `warp rotate` | Jalankan kontrak Bagian 6 dengan backend `wgcf`. Dengan backend `cli`, lakukan disconnect/connect sekali dan exit 0 hanya bila blok berubah (best-effort, tanpa jaminan retry). |
| `warp ensure` | Dipakai saat boot: tunnel + bridge hidup, env service dipasang ulang bila perlu. |
| `warp status` | Backend, path binary, PID tunnel, port, blok sekarang, hasil rotasi terakhir. |
| `warp doctor` | Binary, port, PID basi, status service lama, permission state, artefak `tjk-warp`. |
| `warp migrate` | Migrasi dari `.9router-warp` (Bagian 7). |
| `warp backend wgcf\|cli\|auto` | Pilih backend. Default `auto`: `wgcf` bila binary ditemukan, selain itu `cli`. |

Opsi:

- `warp rotate --attempts N` (1–20, default 8)
- `warp rotate --json` (output terstruktur untuk watcher)
- `warp rotate --reason free-limit` (mencatat blok lama sebagai 429 di ledger)
- `warp rotate --no-restart` (watcher yang akan restart service sendiri)
- `warp migrate --dry-run` (cetak rencana, tidak menulis)

Pilihan backend disimpan di `~/.config/opencode/unlimited-warp.json` pada field `backend` (`auto` default) dan dipakai semua perintah `warp`.

Exit code:

- `0` sukses / sehat
- `1` gagal atau percobaan habis
- `2` error usage/config
- `3` lock sedang dipegang proses lain

### 5.4 Watcher

`lib/watcher.js` di-port dari salinan live. Perubahan:

- Saat start, panggil `warp ensure` sekali.
- Panggil `warp rotate --json --reason free-limit --no-restart`.
- Bila rotasi gagal, catat dan tunggu cooldown 5 menit sebelum mencoba lagi.
- Setelah rotasi sukses, lanjutkan `clear` + `opencode service restart` seperti sekarang.

### 5.5 File yang disentuh

Baru:

- `lib/warp-engine.js`
- `scripts/test-warp.js`
- `docs/superpowers/specs/2026-12-01-warp-engine-design.md`

Diubah:

- `bin/opencode-unlimited` (cmdWarp, help, status, watch wiring)
- `lib/watcher.js` (port dari live + ensure + flag rotasi)
- `install.sh` (opsional salin binary dari `~/.9router-warp/bin`; bila sumber tidak ada, lewati dengan info, bukan gagal)
- `.github/workflows/ci.yml` (jalankan test-warp)
- `README.md`

Tidak disentuh:

- `lib/proxy-bridge.js`, `lib/session-reid.js`, `lib/db-tools.js`, `lib/identity.js`, `lib/oc-info.js`, `lib/model-switch.js`, `lib/log-watch.js`, `lib/proxy-health.js`, `plugins/unlimited-shield.js`, `bin/opencode-unlimited.ps1`.

## 6. Kontrak rotasi

### 6.1 Baseline

1. Tulis lock `unlimited-warp.lock` (PID + timestamp). Lock lebih dari 15 menit dianggap basi dan boleh diambil alih. Lock yang masih dipegang proses hidup menghasilkan exit 3. Lock dilepas di blok `finally` saat proses keluar.
2. Baca `lastBlock` dari state sebagai baseline cadangan. Bila tunnel hidup dan `sampleBlock` berhasil, blok mayoritas tunnel yang sedang hidup dipakai sebagai baseline, karena blok itulah yang benar-benar sedang dipakai kuota; state bisa basi setelah rollback atau reconnect di luar engine. State hanya dipakai bila tunnel tidak terbaca.
3. Bila state tidak punya `lastBlock` (run pertama), ambil `sampleBlock(cfg.proxy)`; bila tunnel sehat dan blok terbaca, simpan sebagai baseline dan laporkan `baseline`, bukan `changed`; exit 0.
4. Bila tidak ada baseline dari state maupun tunnel, keluar dengan `no-baseline` exit 1; jangan register akun baru tanpa titik pembanding.

> Amendment 2026-12-02 (acceptance): WARP reconnect setelah rollback bisa mendarat di blok berbeda dari `lastBlock`. Karena itu baseline memakai blok live bila terbaca, dan setiap rollback yang sukses me-resample tunnel yang dipulihkan lalu memperbarui `lastBlock`/`lastIp` (tetap dengan `lastResult: "failed"`). Tanpa ini, rotasi berikutnya bisa mengklaim `changed` terhadap state basi padahal blok live tidak berubah.

### 6.2 Loop

Untuk `attempt = 1..maxAttempts`:

1. Salin akun, profile, dan config tunnel saat ini ke `rollback/` (hanya sekali, sebelum percobaan pertama).
2. Register akun baru. Bila Cloudflare membalas 429:
   - backoff 30, 60, 120 detik untuk maksimal 3 retry registrasi pada percobaan ini;
   - bila masih 429, hentikan loop dan jalankan rollback (Bagian 6.4); exit 1.
3. Generate profile, bangun config tunnel, simpan kandidat di `candidate/`.
4. Stop tunnel lama (bila masih hidup), start kandidat di port `51888`, tunggu healthy maksimal 20 detik. Selama percobaan berlangsung rute sempat tidak tersedia; ini disengaja karena pemicu utamanya limit yang sudah habis, dan rollback mengembalikan rute lama bila semua percobaan gagal.
5. Ambil `sampleBlock` pada kandidat.
6. Sukses bila blok mayoritas kandidat berbeda dari blok mayoritas baseline **dan** tunnel healthy.
7. Bila blok mayoritas sama: stop kandidat, simpan akun + config sebagai `attempts/attempt-N.toml` dan `attempts/attempt-N.conf`, backoff 1/2/4/8 detik (cap 15), lanjut.
8. Bila tunnel tidak pernah healthy: stop kandidat, hitung gagal, lanjut percobaan berikutnya.

Tidak ada tunnel yang hidup di antara percobaan. Karena itu setiap abort di tengah loop wajib melewati rollback; jangan hanya "mempertahankan rute lama", karena rute lama sudah berhenti sejak percobaan pertama.

Batas total wall time: 10 menit. Bila terlampaui, hentikan loop dan perlakukan sebagai habis percobaan.

### 6.3 Saat sukses

1. Promosikan `candidate/` menjadi `current/`.
2. Update `unlimited-warp.json`: `lastIp`, `lastBlock`, `attempts`, `lastRotatedAt`.
3. Catat blok baru ke ledger egress (`status 200`).
4. Bila `--reason free-limit`, catat blok lama sebagai `429` dengan note `free-limit`.
5. Bila bukan `--no-restart`, panggil `restartService()`.
6. Cetak `blok lama -> blok baru (percobaan N)`; dengan `--json`, keluarkan objek `{ ok, before, after, attempts, stable }`.

### 6.4 Saat habis percobaan

1. Restore `rollback/` menjadi `current/`.
2. Stop tunnel yang masih hidup (termasuk kandidat yang gagal), lalu start tunnel dari config rollback dan verifikasi healthy. Bila gagal, ulangi start maksimal 3 kali; bila tetap gagal, cetak error yang jelas bahwa egress sedang mati dan state tidak dihapus.
3. Setelah restore sukses, sample blok tunnel yang dipulihkan sekali dan simpan sebagai `lastBlock`/`lastIp`; `lastResult` tetap `failed` dan `lastError` tetap berisi alasan abort.
4. Jangan mengubah environment service atau bridge.
5. Cetak pesan jujur: `blok tidak berubah setelah N percobaan`; exit 1.
6. Watcher memberi cooldown 5 menit.

Rollback yang sama dijalankan untuk abort 429 di tengah loop (Bagian 6.2 langkah 2) dan untuk kegagalan lock/internal lainnya setelah tunnel lama berhenti. Error yang terjadi sebelum snapshot diambil (misalnya sampler melempar) tidak menjalankan rollback: tunnel lama belum disentuh, dan snapshot dari run sebelumnya tidak boleh menimpa config yang sedang melayani trafik. State tetap dicatat `failed`.

### 6.5 Aturan verifikasi

- Perbandingan memakai `blockKey()` dari `lib/egress.js` (`/32` IPv4, `/64` IPv6).
- Baseline dan kandidat sama-sama diukur dengan 3 sampel berjarak 1 detik; blok mayoritas dipakai.
- `stable=true` bila ketiga sampel menghasilkan blok yang sama; bila tidak, `stable=false` tetapi blok mayoritas tetap dipakai.
- Rotasi hanya diklaim sukses bila blok mayoritas kandidat berbeda dari blok mayoritas baseline dan tunnel healthy.
- Keluarga alamat yang dipakai adalah keluarga yang dikembalikan trace default (sama seperti `getEgressIp` saat ini). Bila IPv4 dan IPv6 sama-sama tersedia, keduanya dicatat di state, tetapi perbandingan sukses memakai keluarga default. Ini batasan yang didokumentasikan.

### 6.6 Larangan

- Tidak menghapus akun lama sebelum pengganti terbukti sehat.
- Tidak menulis private key ke log atau stdout.
- Tidak melaporkan sukses bila blok tidak berubah.
- Tidak melakukan `pkill -f wireproxy` global; hanya proses yang command line-nya menunjuk config engine.

## 7. Migrasi

`warp migrate` (Linux saja):

1. Preflight:
   - deteksi unit `warp-rotator` dan statusnya;
   - deteksi proses `wireproxy` yang menunjuk `~/.9router-warp`;
   - cek port `51888` bebas, atau dipegang tunnel engine ini (PID di state cocok dengan proses yang listening).
2. Backup `~/.9router-warp/configs` dan `~/.9router-warp/accounts` ke `~/.local/share/opencode-unlimited/warp/backup-YYYYMMDD-HHMMSS/` (dir `700`, file `600`). Direktori asli tidak dihapus.
3. `sudo systemctl disable --now warp-rotator`; verifikasi `inactive`.
4. SIGTERM proses wireproxy lama; SIGKILL bila masih hidup setelah 5 detik.
5. Salin `wgcf` dan `wireproxy` ke `~/.local/share/opencode-unlimited/warp/bin/`, `chmod +x`.
6. Pakai akun yang ada bila `validateAccount()` lolos (validasi memakai port `51889` supaya tidak bertabrakan dengan tunnel engine yang mungkin masih hidup di `51888`, termasuk start sementara dan health check); bila tidak, register baru.
7. Generate profile + config, start tunnel di `51888`, verifikasi egress.
8. Update `unlimited.json`: `proxy = socks5://127.0.0.1:51888`, `ipMode = warp`.
9. Start bridge, `applyProxy`, `restartService`.
10. Pasang boot hook; verifikasi `warp status` dan probe gratis.

Bila sudo tidak tersedia atau service gagal dimatikan, migrasi berhenti sebelum mengubah state apa pun dan mencetak perintah manual.

## 8. Boot & autostart

Dua baris cron `@reboot`, independen, idempotent. `<cli>` adalah path absolut ke `bin/opencode-unlimited` di repo:

```
@reboot /usr/bin/env node "<cli>" warp ensure >/dev/null 2>&1
@reboot /usr/bin/env node "<cli>" watch start >/dev/null 2>&1
```

- `warp on` memasang baris pertama; `warp off` mencabutnya.
- `watch start` memasang baris kedua; `watch stop` mencabutnya (memperbaiki perilaku live yang tidak mencabut).
- `warp ensure` memanggil `applyProxy(cfg)` ulang, sehingga environment service dan bridge pulih setelah reboot.

## 9. State dan keamanan

| Path | Isi | Permission |
|---|---|---|
| `~/.config/opencode/unlimited-warp.json` | state non-rahasia | `600` |
| `~/.config/opencode/unlimited-warp.lock` | lock rotasi | `600` |
| `~/.config/opencode/unlimited-warp.log` | log rotasi, rotasi file 5 MB | `600` |
| `~/.local/share/opencode-unlimited/warp/` | akun, profile, config, attempts, rollback, backup | `700` |
| `.../warp/wgcf-account.toml` | kredensial WARP | `600` |
| `.../warp/wgcf-profile.conf` | kredensial WARP | `600` |
| `.../warp/wireproxy.conf` | kredensial WARP | `600` |
| `.../warp/bin/` | binary | `700` |

Log hanya memuat: timestamp, attempt, IP, blok, status, dan pesan error yang sudah disanitasi.

## 10. Testing

### 10.1 Otomatis (`scripts/test-warp.js`)

Tanpa jaringan, dijalankan di CI:

1. `buildTunnelConfig`:
   - `Address = 172.16.0.2/32, 2606:.../128` satu baris -> satu baris output berisi v4 + v6.
   - dua baris `Address` terpisah (v4 lalu v6, dan sebaliknya) -> satu baris output berisi keduanya.
   - field hilang -> error.
   - tidak ada fallback alamat hardcoded.
   - urutan keluarga tidak berubah walau profile menaruh IPv6 lebih dulu.
2. `blockKey` / `sameBlock`:
   - IPv4 `/32`, IPv6 `/64`, `::ffff:` mapped, sama/beda.
3. State machine dengan dependency palsu:
   - percobaan 1 sama, percobaan 2 beda -> sukses, `attempts=2`.
   - semua sama -> rollback dipanggil, tunnel lama hidup, exit 1.
   - 429 -> backoff benar, tidak ada klaim sukses.
   - lock dipegang -> exit 3.
   - sampel tidak stabil -> tidak diklaim sukses.
4. `ensure` idempotent: tunnel hidup tidak di-start ulang; tunnel mati di-start dari config terakhir.

### 10.2 CI

- `node --check` untuk file baru.
- `node scripts/test-warp.js` di job Linux.
- Job Windows/macOS tetap syntax-only.

### 10.3 Acceptance manual di mesin operator

1. `warp migrate` -> `systemctl is-active warp-rotator` = `inactive`; bridge upstream `51888`; `warp status` sehat.
2. `warp rotate` tiga kali berturut-turut: setiap run exit 0 hanya bila blok berubah; bila pool sedang lengket dan percobaan habis, exit 1 dengan pesan jujur dan rute lama tetap hidup.
3. Simulasi limit di log -> watcher rotasi dalam ~10 detik, clear, restart; cek `unlimited-watch.log`.
4. Matikan tunnel + bridge -> `warp ensure` memulihkan; `watch start` juga memulihkan.
5. `warp off` -> egress langsung; `warp on` -> tunnel kembali; akun tidak hilang.
6. Failure drill: `OPENCODE_UNLIMITED_WGCF` diarahkan ke script yang selalu exit 1 -> rotasi habis, rute lama tetap jalan, exit 1.
7. `grep -i private` pada log/state -> kosong; permission sesuai tabel.
8. Isi `~/.9router-warp` utuh (kecuali service berhenti); backup ada.

## 11. Risiko dan mitigasi

| Risiko | Mitigasi |
|---|---|
| Pool WARP lengket; blok sama berulang | Retry terbatas + laporan jujur; tidak mengklaim sukses |
| Egress WARP berubah antar koneksi | 3 sampel, mayoritas, flag `stable` |
| Cloudflare 429 saat registrasi | Backoff 30-120 detik, maksimal 3 retry per percobaan, abort lewat rollback |
| IPv4 vs IPv6 tidak cocok dengan jalur app | Catat keduanya; bandingkan keluarga default; dokumentasikan batasan |
| Port 51888 dipakai proses lain | Preflight gagal cepat, tidak menimpa proses asing |
| sudo tidak tersedia | Migrasi berhenti sebelum mengubah state |
| Service lama dihidupkan lagi | Rollback terdokumentasi; `doctor` melaporkan konflik port |
| Secret bocor ke log | Permission 600/700, sanitasi output, test grep |

## 12. Rollback

1. `opencode-unlimited warp off`.
2. `sudo systemctl enable --now warp-rotator`.
3. Kembalikan `unlimited.json`: `proxy = socks5://127.0.0.1:51001`, `ipMode = proxy`.
4. `opencode-unlimited proxy set socks5://127.0.0.1:51001`.
5. Hapus baris cron `warp ensure` bila ada.

Backup akun dan config lama tetap tersedia di direktori data engine.

## 13. Kriteria selesai

- Semua test otomatis lulus dan CI hijau.
- Acceptance manual 1–6 lulus.
- `warp rotate` tidak pernah melaporkan sukses tanpa perubahan blok.
- `warp migrate` bisa dijalankan ulang tanpa merusak state (idempotent).
- README memuat perintah baru, batasan, dan rollback.
- Salinan live ter-deploy dan terverifikasi.
