# ioBroker.schlueter-thermostat

[![NPM version](https://img.shields.io/npm/v/iobroker.schlueter-thermostat.svg)](https://www.npmjs.com/package/iobroker.schlueter-thermostat)
[![Downloads](https://img.shields.io/npm/dm/iobroker.schlueter-thermostat.svg)](https://www.npmjs.com/package/iobroker.schlueter-thermostat)
![Number of Installations](https://iobroker.live/badges/schlueter-thermostat-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/schlueter-thermostat-stable.svg)

[![NPM](https://nodei.co/npm/iobroker.schlueter-thermostat.png?downloads=true)](https://nodei.co/npm/iobroker.schlueter-thermostat/)

![ioBroker](https://img.shields.io/badge/ioBroker-Adapter-blue)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-green)
![License](https://img.shields.io/badge/License-MIT-lightgrey)

**Tests:** ![Test and Release](https://github.com/patricknitsch/ioBroker.schlueter-thermostat/workflows/Test%20and%20Release/badge.svg)

---

##

## 🌍 Overview

<img align="left" src="admin/schlueter-thermostat.jpg" alt="image" width="128" /><p>
This adapter integrates <strong>Schlüter / OJ Microline OWD5 thermostats</strong> into ioBroker via the <strong>official cloud APIs</strong>.

It is based on the HA Integration from @robbinjanssen. For more informations see the documentation.

> Works via the cloud out of the box. Optional **local control**: the adapter can act as the thermostats' device gateway on your LAN (relay or local-only mode) – see the documentation.

##

## 🚀 How to Start

1. Install adapter in ioBroker
2. Open instance configuration
3. Enter:

| Setting       | Description                                                       |
| ------------- | ----------------------------------------------------------------- |
| Username      | Login of your app                                                 |
| Password      | Password of your app                                              |
| OWD5 URL      | Depends on the app (Schlüter, OJ Microline, SWATT, Microtemp)     |
| Customer ID   | Depends on the app (Schlüter: 3, OJ Microline: 1, SWATT: 99, Microtemp: 111) |
| API Key       | The default value works for all WD5 apps                          |
| Poll Interval | Default: 60 seconds                                               |

4. Save & start adapter

Optional local control (for users who know DNS): see the documentation, section _Local control_.

For API-Key you can try with: `f219aab4-9ac0-4343-8422-b72203e2fac9`.
You can find this Key in Forum: `https://community.home-assistant.io/t/mwd5-wifi-thermostat-oj-electronics-microtemp/445601`, so it looks like a
global Key.

##

## Documentation

[🇺🇸 Documentation](./docs/en/README.md)

[🇩🇪 Dokumentation](./docs/de/README.md)

##

## Compact Architecture Overview

### Architecture Badges

![Cloud Architecture](https://img.shields.io/badge/Architecture-Cloud%20API%20Bridge-blue?style=for-the-badge&logo=cloudflare)
![Apply Concept](https://img.shields.io/badge/Control-Apply%20Based-green?style=for-the-badge)
![Local Control](<https://img.shields.io/badge/Local-Relay%20|%20Local%20only%20(in%20testing)-brightgreen?style=for-the-badge>)
![Mode Support](https://img.shields.io/badge/Modes-Schedule%20|%20Comfort%20|%20Manual%20|%20Boost%20|%20Eco%20|%20Frost%20Protection%20|%20Vacation-orange?style=for-the-badge)

### Compact Program Structure

```mermaid
flowchart LR
  UI[User / UI] --> IO[ioBroker States]
  IO --> ADP[Adapter]

  ADP -->|read| OWD5[OWD5 Cloud]
  ADP -->|write| OCD5[OCD5 Cloud]
  OCD5 --> TH[Thermostat]

  TH -->|DNS redirect, port 9513 / 9533| GW[Local gateway]
  GW --> ADP
  GW -.->|relay| VG[Vendor device gateway]

  ADP --> OBJ[Object Tree]
  OBJ --> RO[Read States]
  OBJ --> AP[Apply Controls]
```

### Internal Flow (Mini)

```mermaid
flowchart TB
  READY[onReady] --> LOGIN[Cloud Login]
  LOGIN --> POLL[pollOnce]
  POLL --> UPSERT[Update Objects + States]
  UPSERT --> BACKOFF{All offline?}
  BACKOFF -- yes --> INC[Increase interval up to 1h then 12:00/00:00]
  BACKOFF -- no --> RESET[Reset to base interval]
  INC --> POLL
  RESET --> POLL

  APPLYBTN[Apply Button] --> LOCAL{Connected locally?}
  LOCAL -- yes --> CMD[Local command + acknowledgement]
  LOCAL -- no / failed --> ROUTER[applyRouter]
  ROUTER --> API[updateThermostat]
```

##

## 📌 Notes

- Developed and tested with a single thermostat
- Multi-device environments supported, but feedback welcome

##

## Changelog

<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
* (patricknitsch) **Breaking:** the states `connection`, `softwareVersion` and `thermostatName` of a thermostat moved to `info.connection`, `info.softwareVersion` and `info.thermostatName`. The old ones are deleted at the first start – adjust aliases, scripts and visualisations that use them
* (patricknitsch) New function frost protection (5 °C): `apply.frostProtection.apply` and an icon in the Device Manager and on the dashboard tile; before, it could only be set on the thermostat
* (patricknitsch) New read-only states from the cloud: `settings.sensorType`, `settings.openWindow` and `settings.adaptiveMode`
* (patricknitsch) New function "Flash the display" (`apply.flash.apply` and an icon in the Device Manager) to find a thermostat, via the cloud
* (patricknitsch) Local control, relay: if the vendor gateway stops answering although its connection stays open, the adapter answers the thermostat itself on the same connection; before, the thermostat gave up after a while and was offline until it connected again
* (patricknitsch) Local control, relay: a vendor gateway that does not react to a login no longer delays the thermostat (at most 3 s to connect and 3 s for the answer, then local; the next login is answered at once)
* (patricknitsch) Local control: the log says why a thermostat went offline, how long it was connected and when it last sent something
* (patricknitsch) Local control: a command waits up to 40 s for the answer of the thermostat (before: 10 s), because its Wi-Fi can sleep for about 30 s; an answer that comes even later still updates the states
* (patricknitsch) Live updates from the cloud (WD5, new option in the tab Main, on by default): changes made in the app show up within seconds, polling continues as before
* (patricknitsch) Local control: a short interruption of the local connection no longer leads to a "Thermostat offline" warning, and a longer one leads to one message instead of two
* (patricknitsch) Local control: after sending the weekly schedule the adapter checks whether the thermostat kept it. For this the thermostat connects again and is offline for up to about 90 s; the result is in the log. An unchanged schedule is no longer sent

### 0.13.1 (2026-12-31)
* (patricknitsch) **Changed look:** the dashboard tile looks like the tiles of devices: symbol on a round plate, big value, name and status, tinted while the device is on. It arranges itself for 1×1, 2×½, 2×1, 1×2 and 2×2 instead of being squeezed, and can take the height of its content where the host offers it
* (patricknitsch) Dashboard tile: history of the last hours on the tile, with minimum and maximum of today and a trend arrow; a click on the tile opens the details with all functions and the history of every value (1 h to 7 days). Period, big value and another state for the history are chosen in the settings
* (patricknitsch) Dashboard tile: the setpoint can be changed on a dial in the details; it is held manually after a tap on the button

### 0.13.0 (2026-12-28)
* (patricknitsch) Device Manager: the vacation dialog shows the expected date format correctly when a date is invalid
* (patricknitsch) The thermostat widget was rebuilt with the current ioBroker web component library
* (patricknitsch) js-controller 8.0.2 and admin 8.4.0 or newer are required, so that all functions work (system health, "Used in", help for AI agents)
* (patricknitsch) Update Dependencies
* (patricknitsch) The development tools were updated (TypeScript 7), no change for users

### 0.12.1 (2026-12-18)
* (patricknitsch) The adapter no longer reads `process.env` (repository checker E5049, compact mode): the one-time warning about `HTTPS_PROXY` without `NODE_USE_ENV_PROXY=1` is removed; the proxy hint stays in the documentation

### 0.12.0 (2026-12-17)
* (patricknitsch) The system health of admin shows what only the adapter knows: incomplete or rejected cloud login, local gateway not running, relay without vendor gateway, no thermostat at the local gateway and thermostats sent here by a stale DNS record (message `getHealth`, common.supportedMessages.health)
* (patricknitsch) The objects tab of admin shows that the notifications use the Synology Chat state, also while the instance is stopped (message `getStateUsages`, common.supportedMessages.stateUsages and common.stateUsagesCollector)

### 0.11.0 (2026-12-14)
* (patricknitsch) Documentation: OWD5 URL, customer ID and device gateway (hostname, port) for each app / region (Schlüter, OJ Microline, SWATT, Microtemp, WG4 North America)
* (patricknitsch) Thermostats going offline / online, lost or restored local connections, cloud connection loss and local control warnings are shown in the ioBroker notifications (bell in the admin, forwarded by notification-manager); can be switched off in the settings
* (patricknitsch) Settings `apiKey` and `localUpstreamPin` renamed to `appKey` and `localUpstreamFingerprint` (values are public, not secrets); existing values are migrated automatically on the first start
* (patricknitsch) Removed the "in testing" notes of local control from the settings, the log and the documentation
* (patricknitsch) Cloud requests use the built-in `fetch` of Node.js instead of axios (one dependency less). Behind a proxy, set `NODE_USE_ENV_PROXY=1` in addition to `HTTPS_PROXY` (Node.js 22.21+ / 24+); the adapter warns if it is missing

**Older changelog entries can be found in [CHANGELOG_OLD.md](CHANGELOG_OLD.md).**

## License

MIT License

Copyright (c) 2026 patricknitsch <patricknitsch@web.de>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
