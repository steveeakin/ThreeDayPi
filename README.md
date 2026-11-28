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

Like this project?  Feel free to <a href="https://buymeacoffee.com" target="_blank">
  <img src="https://img.buymeacoffee.com/button-api/?text=Buy me a coffee&emoji=&slug=steveeakin&button_colour=40DCA5&font_colour=ffffff&font_family=Arial&outline_colour=000000&coffee_colour=FFDD00" alt="Buy me a coffee" />
</a> to help support.

---

## License

MIT License
