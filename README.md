# Three-Day Pi Emergency Hub (Node.js Edition)

A lightweight, zero-dependency **72-hour offline emergency server** built in pure Node.js for the **Raspberry Pi 3B+** (and compatible with Pi 4/5, and macOS for local testing).

Inspired by the [Raspberry Pi Three-Day Emergency Kit](https://www.raspberrypi.com/news/keep-calm-and-carry-raspberry-pi-the-computer-in-my-three-day-kit/), this project turns a low-power Raspberry Pi into a self-contained local "mini-internet" that automatically detects grid power outages, spins up a password-protected Wi-Fi hotspot, and serves essential survival information, maps, radio, and entertainment without requiring internet access.

---

## Features

* **Automatic Grid-Outage Watchdog & Hotspot Failover:**
  * Pings your home router every 15 seconds.
  * **2 minutes offline:** Enables power-saving mode (disables HDMI output).
  * **5 minutes offline:** Switches `wlan0` into a WPA2 password-protected local Wi-Fi access point (`Three-Day Pi`) and automatically reverts to your home Wi-Fi when power returns.
* **Outage & Food Safety Dashboard:** Tracks exact blackout start time, elapsed outage duration, and live countdowns for refrigerator (4-hour) and freezer (48-hour) safe-hold windows.
* **Cached Local Weather & NOAA Tides:** Automatically caches local Open-Meteo weather forecasts (`weather.json`) and 7-day NOAA CO-OPS high/low tide predictions (`tides.json`) with an interactive SVG tide curve while online so they remain available during a blackout.
* **Offline Knowledge Libraries (Kiwix):** Automatically detects and serves all `.zim` archives placed in `zim/` (Wikipedia, WikiMed medical guides, iFixit repair manuals, Knots guides, etc.) on port `8080`.
* **Live Software-Defined Radio (RTL-SDR):** Streams live demodulated audio (NFM, WBFM, AM, USB, LSB, and HF Direct Sampling) from a **Nooelec NESDR SMArt v5** (or any RTL2832U/R820T2/R860 dongle) directly to your browser via `rtl_fm` + `ffmpeg`.
* **Offline USA Emergency Map:** Renders vector street maps from a single `usa.pmtiles` archive via HTTP Byte-Range requests using MapLibre GL JS—complete with color-coded emergency overlays for **hospitals/pharmacies**, **police/fire stations**, and **groceries/fuel/water**.
* **Low-Power Local Media Server:** Streams local movies (DVD box-art poster grid), TV shows (grouped season/episode cards with auto-advance), and music (album cover-art cards with auto-advance) via HTTP Byte-Range requests with zero transcoding overhead.

---

## Hardware Requirements

* **Computer:** Raspberry Pi 3 Model B+ (ideal ~2W idle draw), Pi 4, or Pi 5.
* **Storage:**
  * [16GB–64GB microSD card](https://link.amazon/B0hlnQ7uf) for Raspberry Pi OS Lite (64-bit), **plus**
  * [512GB–2TB USB SSD](https://link.amazon/B00gi80lu) (mounted at `/mnt/ssd`) or a 512GB High-Endurance A2 microSD card for archives and media.
* **Radio (Optional):** [Nooelec RTL-SDR v5](https://link.amazon/B0aP5fLEL) (`NESDR SMArt`) + antenna.
* **Backup Power:** [Raspberry Pi UPS HAT](https://link.amazon/B017w5flg) (e.g., Geekworm X1209, PiSugar 2 Plus, Waveshare UPS HAT) and/or a 20,000mAh+ pass-through USB power bank (approx. 150Wh–180Wh needed for 72 hours continuous runtime).

---

## Project Structure

```text
three-day-pi/
├── server.js              # Pure Node.js backend & unified web dashboard
├── config.example.json    # Sample configuration template
├── config.json            # Your local settings (git-ignored)
├── public/                # Local offline MapLibre GL & PMTiles browser bundles
│   ├── maplibre-gl.mjs
│   ├── maplibre-gl-worker.mjs
│   ├── maplibre-gl.css
│   └── pmtiles.js
├── maps/                  # Place usa.pmtiles here
├── zim/                   # Place Wikipedia, WikiMed, iFixit, Knots .zim files here
└── media/
    ├── music/             # Place albums + cover.jpg inside media/music/<Artist - Album>/
    └── videos/
        ├── movies/        # Place .mp4 movies + poster.jpg inside media/videos/movies/
        └── tv/            # Place TV shows inside media/videos/tv/<Show>/<Season>/
    
```

---

## Quick Start: Local Testing on macOS

1. **Install Dependencies via Homebrew:**
   ```bash
   brew install node librtlsdr ffmpeg pmtiles
   ```
   Download the macOS `kiwix-tools` binary archive from [download.kiwix.org/release/kiwix-tools](https://kiwix.org) and place `kiwix-serve` in the project root.

2. **Download Offline Browser Map Assets (`public/`):**
   ```bash
   mkdir -p public maps zim media/videos media/music
   curl -fsSL https://jsdelivr.net -o public/maplibre-gl.mjs
   curl -fsSL https://jsdelivr.net -o public/maplibre-gl-worker.mjs
   curl -fsSL https://jsdelivr.net -o public/maplibre-gl.css
   curl -fsSL https://jsdelivr.net -o public/pmtiles.js
   ```

3. **Download Offline Content Archives:**
   * **ZIM Files:** Download `.zim` archives from [download.kiwix.org/zim](https://kiwix.org) (e.g., `wikipedia_en_all_maxi`, `wikipedia_en_medicine_maxi`, `ifixit_en_all_maxi`) and place them in `zim/`.
   * **USA Map (`maps/usa.pmtiles`):** Extract the contiguous US (zoom 0–14, ~20 GB) from the latest build at [://protomaps.com](https://://protomaps.com/):
     ```bash
     pmtiles extract https://protomaps.com maps/usa.pmtiles --bbox=-125.0,24.3,-66.9,49.4 --maxzoom=14 --download-threads=1
     ```

4. **Configure & Run:**
   ```bash
   cp config.example.json config.json
   node server.js
   ```
   Open `http://localhost:8000` in your browser. Use the **Toggle Simulated Outage** button to test blackout countdown timers.

---

## Raspberry Pi 3B+ Deployment

1. **Install Node.js LTS & Native Tools:**
   ```bash
   curl -fsSL https://nodesource.com | sudo -E bash -
   sudo apt update && sudo apt install -y nodejs rtl-sdr ffmpeg kiwix-tools
   ```

2. **Blacklist Default DVB-T Driver (Required for RTL-SDR) & Allow Port 80:**
   ```bash
   echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/blacklist-rtl.conf
   sudo modprobe -r dvb_usb_rtl28xxu 2>/dev/null || true
   sudo setcap 'cap_net_bind_service=+ep' \$(which node)
   ```

3. **Create the Password-Protected Emergency Wi-Fi Hotspot:**
   Replace `YourStrongPasswordHere` with a WPA2 password (8–63 characters):
   ```bash
   sudo nmcli con add type wifi ifname wlan0 con-name ThreeDayHotspot autoconnect no ssid "Three-Day Pi"
   sudo nmcli con modify ThreeDayHotspot 802-11-wireless.mode ap 802-11-wireless.band bg ipv4.method shared
   sudo nmcli con modify ThreeDayHotspot wifi-sec.key-mgmt wpa-psk wifi-sec.psk "YourStrongPasswordHere"
   echo "pi ALL=(ALL) NOPASSWD: /usr/bin/nmcli" | sudo tee /etc/sudoers.d/threedaypi
   ```

4. **Auto-Start on Boot (`systemd`):**
   Create `/etc/systemd/system/threedaypi.service`:
   ```ini
   [Unit]
   Description=Three-Day Pi Emergency Hub
   After=network.target

   [Service]
   User=pi
   WorkingDirectory=/home/pi/three-day-pi
   ExecStart=/usr/bin/node /home/pi/three-day-pi/server.js
   Restart=always

   [Install]
   WantedBy=multi-user.target
   ```
   Enable and start the service:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now threedaypi
   ```

---

## Media Organization & Video Compatibility

* **Artwork:** Drop `poster.jpg` or `cover.jpg` inside any movie, TV show, or album folder to display box/album art automatically.
* **Browser-Compatible Video Audio:** HTML5 `<video>` requires **AAC** or **MP3** audio (AC3/DTS surround tracks will play silently). To batch-convert audio tracks to stereo AAC without re-encoding video:
  ```bash
  ffmpeg -i input.mkv -c:v copy -c:a aac -ac 2 -b:a 192k -movflags +faststart output.mp4
  ```

---

## Support

Like this project?  Feel free to support!

<a href="https://www.buymeacoffee.com/steveeakin" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/arial-green.png" alt="Buy Me a Coffee" style="height: 60px !important;width: 217px !important;" ></a>

---

## Optional: Offline HTTPS Setup (`mkcert`)

Public SSL certificates (like Let's Encrypt) cannot renew or check revocation lists during a grid blackout. To run your hub over **HTTPS (`https://threedaypi.local`)** completely offline with a valid browser padlock, generate a private local Root CA using [`mkcert`](https://github.com).

> **Note:** HTTPS is completely optional. If the `certs/` folder is absent, `server.js` automatically runs over plain HTTP (`port 80`).

### 1. Generate Your 10-Year Local Certificate (on Mac or Pi)

Install `mkcert` and generate a certificate covering your chosen `.local` hostname, `localhost`, and the default Raspberry Pi hotspot IP (`10.42.0.1`):

```bash
sudo apt install -y mkcert libnss3-tools

mkcert -install
mkdir -p certs public

mkcert -cert-file certs/cert.pem -key-file certs/key.pem \
  threedaypi.local localhost 127.0.0.1 10.42.0.1

# Copy the Root CA into public/ so phones can download it directly from the Pi
cp "\$(mkcert -CAROOT)/rootCA.pem" public/rootCA.pem
```

Make sure `certs/` and `public/rootCA.pem` are listed in your `.gitignore` so your private key is never committed to GitHub. When `certs/cert.pem` and `certs/key.pem` exist, `server.js` automatically starts HTTPS on port `443` and redirects HTTP traffic to HTTPS while keeping `http://<hostname>/public/rootCA.pem` accessible for initial device setup.

### 2. One-Time Trust Setup on Family Phones & Tablets

Each phone or tablet only needs to install `rootCA.pem` **once** before a blackout:

1. Connect the device to your home Wi-Fi (or the `Three-Day Pi` hotspot) and open:
   `https://threedaypi.local`
2. **iPhone / iPad (iOS / iPadOS):**
   * Tap **Allow** when prompted to download the configuration profile.
   * Open **Settings → General → VPN & Device Management**, tap the `mkcert` profile, and tap **Install**.
   * Open **Settings → General → About → Certificate Trust Settings** and toggle **Full Trust** ON for the `mkcert` root certificate.
3. **Android:**
   * Open **Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**.
   * Tap **Install anyway** and select the downloaded `rootCA.pem` file.
4. **macOS / Windows:**
   * Double-click `rootCA.pem` to add it to **Keychain Access** (macOS) or **Trusted Root Certification Authorities** (Windows) and set trust to **Always Trust**.

---

## License

MIT License
