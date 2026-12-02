# Warp engine acceptance — 2026-12-02

Branch: `feat/warp-engine` (repo kerja). Salinan live: `/home/sofyan/OpenCode-Unlimited`.
Backup salinan live sebelum deploy: `/tmp/opencode/live-backup-20261202/`.

Catatan metode: langkah yang menyentuh service OpenCode dan crontab dijalankan di
sandbox dengan `XDG_CONFIG_HOME=/tmp/opencode/warp-e2e/config`,
`XDG_DATA_HOME=/tmp/opencode/warp-e2e/data`, serta shim `opencode` dan `crontab`
di `/tmp/opencode/warp-e2e/bin`. Shim mencatat panggilan, bukan mengubah service
atau crontab asli. Langkah `sudo` ditandai **operator-manual** karena
`sudo -n true` gagal (`sudo: a password is required`).

## 1. Deploy salinan live

```text
cp lib/warp-engine.js lib/watcher.js /home/sofyan/OpenCode-Unlimited/lib/
cp scripts/test-warp.js /home/sofyan/OpenCode-Unlimited/scripts/
cp bin/opencode-unlimited /home/sofyan/OpenCode-Unlimited/bin/
node --check bin/opencode-unlimited   → exit 0
node --check lib/watcher.js           → exit 0
node --check lib/warp-engine.js       → exit 0
node scripts/test-warp.js             → 52 passed, stderr empty
```

Perubahan lokal salinan live (`warp-cli` system-mode fallback, `rotateWarpIp` di
`run`) tidak ditimpa; perilakunya diport ke branch di commit `0891238`.

## 2. Migrasi

Live, dry-run:

```text
$ opencode-unlimited warp migrate --dry-run
==> migrate dry-run
      unit       : warp-rotator active
      legacy pids: 167966
      backup to  : /home/sofyan/.local/share/opencode-unlimited/warp/backup-20261202-061757
      port       : 51888 (free)
exit 0
```

Live, migrate nyata:

```text
$ opencode-unlimited warp migrate
  [x] migrate aborted: service-stop-failed (sudo: a password is required)
      sudo systemctl disable --now warp-rotator
      backup at /home/sofyan/.local/share/opencode-unlimited/warp/backup-20261202-061757
exit 2
```

Legacy tetap utuh: `warp-rotator` masih `active`/`enabled`, wireproxy legacy
(PID 167966, port 51001) masih hidup. Backup `700`, isi backup `600`.

**Operator-manual:** jalankan `sudo systemctl disable --now warp-rotator`, lalu
ulangi `opencode-unlimited warp migrate` untuk menyelesaikan migrasi live.

Sandbox, migrasi penuh (tanpa sudo, `systemctl` di-stub):

```json
{"ok":true,"result":"migrated","block":"104.28.218.132/32",
 "backup":"/tmp/opencode/warp-e2e/data/opencode-unlimited/warp/backup-20261202-061911"}
```

Tunnel hidup di `51888`, `warp status` melaporkan backend `wgcf`. State `600`,
direktori data `700`, akun `600`.

## 3. Rotasi

Sandbox, `warp rotate --json --no-restart`:

| Rotasi | before | after | attempts | hasil |
|---|---|---|---|---|
| 1 | `104.28.218.132/32` | `104.28.218.135/32` | 5 | `changed`, `stable: true` |
| 2 | `104.28.218.135/32` | `104.28.218.132/32` | 1 | `changed` |
| 3 | `104.28.218.132/32` | `104.28.250.136/32` | 7 | `changed` |
| 4 (setelah drill) | `104.28.218.136/32` | `104.28.218.132/32` | 1 | `changed` |

Percobaan 3x yang gagal berakhir jujur:

```json
{"ok":false,"reason":"exhausted","before":"104.28.218.132/32",
 "attempts":3,"stable":false,"rollback":{"restored":true},
 "error":"block unchanged: 104.28.218.132/32"}
```

Dua bug nyata ditemukan acceptance dan diperbaiki:

1. `9d22ad4` — `wgcf` meninggalkan file akun kandidat setelah register gagal,
   sehingga retry berikutnya mati dengan `existing account detected`. Engine kini
   menghapus file kandidat sebelum setiap register; test `49 passed`.
2. `d1ed3b9` — setelah rollback, tunnel yang dipulihkan bisa mendarat di blok
   berbeda dari `lastBlock` (terbukti: state `.250.136`, live `.132`). Baseline
   rotasi sekarang memakai blok live bila terbaca (state hanya fallback), dan
   rollback yang sukses me-resample blok tunnel yang dipulihkan. Test `52 passed`.
3. Final review — error sebelum snapshot (mis. sampler melempar) tidak lagi
   menjalankan rollback dari snapshot run sebelumnya; tunnel yang sedang hidup
   dibiarkan utuh. Test `52 passed`.

## 4. Watcher

Sandbox, log sintetis berisi `Free usage limit reached`:

```text
2026-12-02T06:54:03.639Z watcher started (pid 201097, poll 3000ms)
2026-12-02T06:54:05.447Z warp ensure exit 0
2026-12-02T06:54:20.463Z limit detected, rotating
2026-12-02T06:56:29.017Z warp rotate exit 0 104.28.218.132/32 -> 104.28.218.135/32
2026-12-02T06:56:29.660Z stuck limit rows cleared
2026-12-02T06:56:29.677Z service restart exit 0
```

`watch status` melaporkan watcher hidup; `watch stop` menghentikan PID dan
menghapus autostart. State akhir: tunnel healthy di blok `.135` (sama dengan
`lastBlock`).

## 5. Ensure, off, on

Sandbox:

```text
$ warp off
  [+] service proxy cleared, direct egress
  [+] warp off, direct egress              → tunnel stopped, proxy ""
$ warp on
  [+] bridge up on 127.0.0.1:8899 -> socks5://127.0.0.1:51888
  [+] upstream reachable
  [+] service proxy set: http://127.0.0.1:8899
  [+] warp on: 104.28.218.132/32 via socks5://127.0.0.1:51888
```

`ensure` setelah tunnel dan bridge dibunuh:

```text
$ warp ensure
  [+] bridge up on 127.0.0.1:8899 -> socks5://127.0.0.1:51888
  [+] upstream reachable
  [+] warp ensure: started, block 104.28.218.132/32
exit 0
```

PID tunnel berubah `199370 → 199884`, blok tetap `.132`, mtime
`wgcf-account.toml` tidak berubah (tidak ada registrasi ulang). Panggilan
`service set env`/`service restart` tercatat di shim, bukan service asli.

## 6. Failure drill

```text
$ OPENCODE_UNLIMITED_WGCF=/bin/false warp rotate --json --no-restart --attempts 1
{"ok":false,"reason":"exhausted","error":"wgcf register failed (exit 1): ",
 "rollback":{"restored":true}}                                  exit 1
```

Sesudah drill: tunnel healthy, blok live `104.28.218.136/32`, state
`lastBlock: 104.28.218.136/32`, `lastResult: "failed"` — state mengikuti blok
yang benar-benar dipulihkan.

## 7. Secret dan permission

```text
600  ~/.config/opencode/unlimited-warp.json
600  ~/.config/opencode/unlimited-warp.log
700  ~/.local/share/opencode-unlimited/warp
600  ~/.local/share/opencode-unlimited/warp/wgcf-account.toml
600  ~/.local/share/opencode-unlimited/warp/wireproxy.conf
```

`grep -riE 'private_key|access_token|PrivateKey'` pada state dan log: tidak ada
hasil. Pencarian string berbentuk UUID/secret di log: tidak ada hasil.

## 8. Rollback

Tidak dijalankan karena migrasi live belum selesai (legacy masih aktif), jadi
belum ada perubahan live yang perlu di-rollback. Prosedur tetap terdokumentasi
di README/spec:

```bash
opencode-unlimited warp off
sudo systemctl enable --now warp-rotator
opencode-unlimited proxy set socks5://127.0.0.1:51001
crontab -l | grep "warp ensure" || true
```

**Operator-manual** (butuh sudo): tiga perintah pertama di atas.

## 9. Sisa langkah operator

1. `sudo systemctl disable --now warp-rotator`
2. `cd /home/sofyan/OpenCode-Unlimited && ./bin/opencode-unlimited warp migrate`
3. `./bin/opencode-unlimited warp on` lalu `warp status` dan `warp doctor`
4. Bila ingin rotasi otomatis: `./bin/opencode-unlimited watch start`

Setelah langkah 1–2, jalankan `warp doctor`; legacy-service harus hilang dari
daftar temuan dan port `51888` menjadi milik engine.
