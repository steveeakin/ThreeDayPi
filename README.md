# Three-Day Pi Emergency Hub (Node.js Edition)

A lightweight, zero-dependency **72-hour offline emergency server** built in pure Node.js for the **Raspberry Pi 3B+** (and compatible with Pi 4/5, and macOS for local testing).

Inspired by the [Raspberry Pi Three-Day Emergency Kit](https://www.raspberrypi.com/news/keep-calm-and-carry-raspberry-pi-the-computer-in-my-three-day-kit/), this project turns a low-power Raspberry Pi into a self-contained local "mini-internet" that automatically detects grid power outages, spins up a password-protected Wi-Fi hotspot, and serves essential survival information, maps, radio, and entertainment without requiring internet access.

---

## Features

- **Automatic Grid-Outage Watchdog & Hotspot Failover:**
  - Pings your home router every 15 seconds.
  - **2 minutes offline:** Enables power-saving mode (disables HDMI output).
  - **5 minutes offline:** Switches `wlan0` into a WPA2 password-protected local Wi-Fi access point (`Three-Day Pi`) and automatically reverts to your home Wi-Fi when power returns.
- **Outage & Food Safety Dashboard:** Tracks exact blackout start time, elapsed outage duration, and live countdowns for refrigerator (4-hour) and freezer (48-hour) safe-hold windows.
- **Cached Local Weather & NOAA Tides:** Automatically caches local Open-Meteo weather forecasts (`weather.json`) and 7-day NOAA CO-OPS high/low tide predictions (`tides.json`) with an interactive SVG tide curve while online so they remain available during a blackout.
- **Offline Knowledge Libraries (Kiwix):** Automatically detects and serves all `.zim` archives placed in `zim/` (Wikipedia, WikiMed medical guides, iFixit repair manuals, Knots guides, etc.) on port `8080`.
- **Live Software-Defined Radio (RTL-SDR):** Streams live demodulated audio (NFM, WBFM, AM, USB, LSB, and HF Direct Sampling) from a **Nooelec NESDR SMArt v5** (or any RTL2832U/R820T2/R860 dongle) directly to your browser via `rtl_fm` + `ffmpeg`.
- **Offline USA Emergency Map:** Renders vector street maps from a single `usa.pmtiles` archive via HTTP Byte-Range requests using MapLibre GL JS—complete with color-coded emergency overlays for **hospitals/pharmacies**, **police/fire stations**, and **groceries/fuel/water**.
- **Low-Power Local Media Server:** Streams local movies (DVD box-art poster grid), TV shows (grouped season/episode cards with auto-advance), and music (album cover-art cards with auto-advance) via HTTP Byte-Range requests with zero transcoding overhead.

---

## Hardware Requirements

- **Computer:** Raspberry Pi 3 Model B+ (ideal ~2W idle draw), Pi 4, or Pi 5.
- **Storage:**
  - [16GB–64GB microSD card](https://link.amazon/B0hlnQ7uf) for Raspberry Pi OS Lite (64-bit), **plus**
  - [512GB–2TB USB SSD](https://link.amazon/B00gi80lu) (mounted at `/mnt/ssd`) or a 512GB High-Endurance A2 microSD card for archives and media.
- **Radio (Optional):** [Nooelec RTL-SDR v5](https://link.amazon/B0aP5fLEL) (`NESDR SMArt`) + antenna.
- **Backup Power:** [Raspberry Pi UPS HAT](https://link.amazon/B017w5flg) (e.g., Geekworm X1209, PiSugar 2 Plus, Waveshare UPS HAT) and/or a 20,000mAh+ pass-through USB power bank (approx. 150Wh–180Wh needed for 72 hours continuous runtime).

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

## Raspberry Pi 3B+ Deployment

Assuming your Pi already has working Wi-Fi configured in NetworkManager, connect via SSH, update your system, and install the required runtime packages.

### 1. Install Core System, Radio & Knowledge Packages

```bash
sudo apt update && sudo apt install -y \
  kiwix-tools \
  rtl-sdr \
  ffmpeg \
  git \
  curl \
  ca-certificates \
  avahi-daemon \
  network-manager
```

#### What Each Package Does
- **`nodejs`:** Runs `server.js` (the zero-dependency web server, API, range streamer, and outage watchdog).
- **`kiwix-tools`:** Provides `kiwix-serve` to host offline `.zim` archives (Wikipedia, WikiMed, iFixit, Knots) on port `8080`.
- **`rtl-sdr`:** Provides `rtl_fm` and USB drivers to tune and demodulate live AM/FM/SSB/HF radio from a Nooelec NESDR SMArt v5 dongle.
- **`ffmpeg`:** Transcodes raw `rtl_fm` PCM audio into browser-compatible MP3 streams on the fly.
- **`avahi-daemon`:** Broadcasts mDNS so devices on your local network or hotspot can reach the Pi via `http://tricorder.local` (or your chosen hostname) without memorizing IP addresses.
- **`network-manager`:** Provides `nmcli` for automated Wi-Fi hotspot failover during grid outages.
- **`git` / `curl` / `ca-certificates`:** Used to clone the repository, fetch browser map libraries, and cache weather/NOAA tide data while online.

### 2. Install Node.js (v20 LTS)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

### 3. One-Time Hardware & Port Permissions

Run these commands once so Node.js can bind to ports `80`/`443` without running as `root`, Linux doesn't claim the RTL-SDR dongle as a TV tuner, and your user can run `nmcli` and power-saving commands without a password prompt:

```bash
# Allow Node.js to bind to privileged ports 80 (HTTP) and 443 (HTTPS)
sudo setcap 'cap_net_bind_service=+ep' $(which node)

# Prevent the default kernel DVB-T TV driver from locking the RTL-SDR USB dongle
echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/blacklist-rtl.conf
sudo modprobe -r dvb_usb_rtl28xxu 2>/dev/null || true

# Add your user to the plugdev group for USB SDR access
sudo usermod -aG plugdev $USER

# Enable multicast DNS (mDNS)
sudo systemctl enable --now avahi-daemon

# Grant passwordless sudo for Wi-Fi failover and power-save controls
echo "$USER ALL=(ALL) NOPASSWD: /usr/bin/nmcli, /usr/bin/tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor, /bin/sh -c echo * > /sys/class/graphics/fb0/blank" | sudo tee /etc/sudoers.d/threedaypi
sudo chmod 440 /etc/sudoers.d/threedaypi
```

*(Reboot or log out and back in once after adding `$USER` to `plugdev` so USB permissions take effect.)*

### 4. Create the Password-Protected Emergency Wi-Fi Hotspot

Your existing home Wi-Fi connection in NetworkManager is left intact—make sure whatever connection name `server.js` uses to restore home Wi-Fi matches an existing profile in `nmcli con show`.

Replace `YourStrongPasswordHere` with a WPA2 password (8–63 characters):

```bash
sudo nmcli con add type wifi ifname wlan0 con-name ThreeDayHotspot autoconnect no ssid "Three-Day Pi"
sudo nmcli con modify ThreeDayHotspot 802-11-wireless.mode ap 802-11-wireless.band bg ipv4.method shared
sudo nmcli con modify ThreeDayHotspot wifi-sec.key-mgmt wpa-psk wifi-sec.psk "YourStrongPasswordHere"
```

### 5. Auto-Start on Boot (`systemd`)

Replace `<your-username>` with your Linux username.

Create `/etc/systemd/system/threedaypi.service`:

```bash
sudo tee /etc/systemd/system/threedaypi.service > /dev/null <<'EOF'
[Unit]
Description=Three-Day Pi Emergency Hub
After=network-online.target NetworkManager.service
Wants=network-online.target

[Service]
User=<your-username>
WorkingDirectory=/home/<your-username>/three-day-pi
ExecStart=/usr/bin/node /home/<your-username>/three-day-pi/server.js
Restart=always

[Install]
WantedBy=multi-user.target
EOF
```

Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now threedaypi
```

When you update the code, restart the service:

```bash
sudo systemctl restart threedaypi
```

---

## External SSD Storage & Symlink Setup (`/mnt/ssd`)

To keep your Git repository lightweight and easy to update (`git pull`) while storing large `.zim` libraries, map tiles, and media on an external USB SSD, mount the drive at `/mnt/ssd` and symlink the data folders into your project directory.

### 1. Identify Your SSD's UUID & Filesystem

Plug in your USB SSD and run:

```bash
lsblk -f
```

Locate your external partition (for example, `sda1` or `sda2`) and note its **`UUID`** and **`FSTYPE`** (`ext4` is recommended for Linux permissions and reliability; `exfat` also works if transferring files from macOS/Windows).

### 2. Configure Automatic Boot Mount (`/etc/fstab`)

Create the mount point and add an entry to `/etc/fstab` using `nofail` (so the Pi still boots normally even if the SSD is unplugged):

```bash
sudo mkdir -p /mnt/ssd
```

Open `/etc/fstab`:

```bash
sudo vi /etc/fstab
```

Add **one** of the following lines at the bottom (replace `YOUR-UUID-HERE` with your drive's actual UUID):

- **If formatted as `ext4` (Recommended):**
  ```text
  UUID=YOUR-UUID-HERE  /mnt/ssd  ext4  defaults,noatime,nofail  0  2
  ```
- **If formatted as `exfat` (Cross-platform macOS/Windows):**
  ```text
  UUID=YOUR-UUID-HERE  /mnt/ssd  exfat  defaults,uid=1000,gid=1000,nofail  0  0
  ```

Mount the drive and verify ownership:

```bash
sudo systemctl daemon-reload
sudo mount -a
sudo chown -R $USER:$USER /mnt/ssd
```

### 3. Create SSD Folders & Symlink Into Your Git Directory

Create the storage directories on the SSD and link them into your `three-day-pi` repository so you can manage everything from one working path:

```bash
cd ~/three-day-pi

# 1. Create target directories on the SSD
mkdir -p /mnt/ssd/zim /mnt/ssd/maps /mnt/ssd/media/videos /mnt/ssd/media/music

# 2. Remove any empty local placeholder folders in the repo
rm -rf zim maps media

# 3. Symlink the SSD directories into your Git working path
ln -s /mnt/ssd/zim ./zim
ln -s /mnt/ssd/maps ./maps
ln -s /mnt/ssd/media ./media
```

Verify the symlinks point cleanly to `/mnt/ssd`:

```bash
ls -la ~/three-day-pi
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
   curl -fsSL https://cdn.jsdelivr.net/npm/maplibre-gl@4/dist/maplibre-gl.mjs -o public/maplibre-gl.mjs
   curl -fsSL https://cdn.jsdelivr.net/npm/maplibre-gl@4/dist/maplibre-gl-csp-worker.mjs -o public/maplibre-gl-worker.mjs
   curl -fsSL https://cdn.jsdelivr.net/npm/maplibre-gl@4/dist/maplibre-gl.css -o public/maplibre-gl.css
   curl -fsSL https://cdn.jsdelivr.net/npm/pmtiles@3/dist/pmtiles.js -o public/pmtiles.js
   ```

3. **Download Offline Content Archives:**
   - **ZIM Files:** Download `.zim` archives from [download.kiwix.org/zim](https://kiwix.org) (e.g., `wikipedia_en_all_maxi`, `wikipedia_en_medicine_maxi`, `ifixit_en_all_maxi`) and place them in `zim/`.
   - **USA Map (`maps/usa.pmtiles`):** Extract the contiguous US (zoom 0–14, ~20 GB) from a Protomaps build:
     ```bash
     pmtiles extract https://build.protomaps.com/<YYYYMMDD>.pmtiles maps/usa.pmtiles --bbox=-125.0,24.3,-66.9,49.4 --maxzoom=14 --download-threads=1
     ```

4. **Configure & Run:**
   ```bash
   cp config.example.json config.json
   node server.js
   ```
   Open `http://localhost:8000` in your browser. Use the **Toggle Simulated Outage** button to test blackout countdown timers.

---

## Media Organization & Video Compatibility

- **Artwork:** Drop `poster.jpg` or `cover.jpg` inside any movie, TV show, or album folder to display box/album art automatically.
- **Browser-Compatible Video Audio:** HTML5 `<video>` requires **AAC** or **MP3** audio (AC3/DTS surround tracks will play silently). To batch-convert audio tracks to stereo AAC without re-encoding video:
  ```bash
  ffmpeg -i input.mkv -c:v copy -c:a aac -ac 2 -b:a 192k -movflags +faststart output.mp4
  ```

---

## Power Saving & 72-Hour Battery Optimization

The server includes two built-in power-saving mechanisms alongside optional Raspberry Pi hardware tweaks to maximize runtime on a UPS HAT or USB battery bank (~1.8W–2.2W idle draw on a Raspberry Pi 3B+):

### 1. Automatic & Manual Hotspot / Low-Power Modes
- **Automatic Blackout Failover:** If the Pi cannot ping your home router (`routerIp` in `config.json`) for **2 minutes**, it disables HDMI output. After **5 minutes**, it switches `wlan0` into the `ThreeDayHotspot` Wi-Fi access point. When router power returns, it automatically restores your home Wi-Fi connection.
- **Manual Travel / Hotspot Mode:** Click **Enable Hotspot / Travel Mode** on the **Power & Food Safety** card before unplugging or traveling with the Pi to immediately shut off HDMI output and broadcast the `Three-Day Pi` hotspot without waiting for ping timeouts.

### 2. Hardware Power Tweaks (`/boot/firmware/config.txt`)

To disable unused onboard radios (Bluetooth, analog audio) and status LEDs on a headless Raspberry Pi, edit `/boot/firmware/config.txt` with `vi`:

```bash
sudo vi /boot/firmware/config.txt
```

Press `G` to jump to the bottom of the file, press `o` to open a new line in insert mode, and add:

```ini
# Three-Day Pi Headless Power Savings
dtoverlay=disable-bt
dtparam=audio=off
dtparam=act_led_trigger=none
dtparam=act_led_activelow=off
dtparam=pwr_led_trigger=none
dtparam=pwr_led_activelow=off
```

Press `Esc`, type `:wq`, and press `Enter` to save and exit `vi`, then reboot (`sudo reboot`).

---

## Support

Like this project? Feel free to support!

<a href="https://www.buymeacoffee.com/steveeakin" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/arial-green.png" alt="Buy Me a Coffee" style="height: 60px !important;width: 217px !important;" ></a>

---

## Optional: Offline HTTPS Setup (`mkcert`)

Public SSL certificates (like Let's Encrypt) cannot renew or check revocation lists during a grid blackout. To run your hub over **HTTPS (`https://threedaypi.local`)** completely offline with a valid browser padlock, generate a private local Root CA using [`mkcert`](https://github.com/FiloSottile/mkcert).

> **Note:** HTTPS is completely optional. If the `certs/` folder is absent, `server.js` automatically runs over plain HTTP (`port 80`).

### 1. Generate Your 10-Year Local Certificate (on Mac or Pi)

Install `mkcert` and generate a certificate covering your chosen `.local` hostname, `localhost`, and the default Raspberry Pi hotspot IP (`10.42.0.1`):

```bash
sudo apt install -y mkcert libnss3-tools

mkcert -install
mkdir -p certs public
```

#### Generate 10-Year Offline HTTPS Certificates

Run the included helper script once on your Raspberry Pi (or Mac) to generate a 10-year local Root CA and server certificate tailored to your machine's `.local` hostname (and IP address if you have a static one).

This creates `certs/cert.pem` and `certs/key.pem` (ignored by Git) and places `public/rootCA.pem` so devices on your network can download and trust it at `http://<hostname>.local/public/rootCA.pem`.

```bash
chmod +x generate-certs.sh
./generate-certs.sh threedaypi.local 3daypi.local
```

### 2. One-Time Trust Setup on Family Phones & Tablets

Each phone or tablet only needs to install `rootCA.pem` **once** before a blackout:

1. Connect the device to your home Wi-Fi (or the `Three-Day Pi` hotspot) and open:
   `https://threedaypi.local`
2. **iPhone / iPad (iOS / iPadOS):**
   - Tap **Allow** when prompted to download the configuration profile.
   - Open **Settings → General → VPN & Device Management**, tap the `mkcert` profile, and tap **Install**.
   - Open **Settings → General → About → Certificate Trust Settings** and toggle **Full Trust** ON for the `mkcert` root certificate.
3. **Android:**
   - Open **Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**.
   - Tap **Install anyway** and select the downloaded `rootCA.pem` file.
4. **macOS / Windows:**
   - Double-click `rootCA.pem` to add it to **Keychain Access** (macOS) or **Trusted Root Certification Authorities** (Windows) and set trust to **Always Trust**.

---

## License

MIT License