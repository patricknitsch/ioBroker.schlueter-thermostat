# CLAUDE.md

Guidelines for working on **ioBroker.schlueter-thermostat**, an ioBroker adapter for Schlüter DITRA-HEAT / OJ Microline floor heating thermostats. It talks to the OJ cloud (OWD5 read, OCD5 write) and, as a beta, can act as the thermostats' own device gateway on the LAN ("local control").

## Project layout

| Path | Purpose |
|---|---|
| `main.js` | Adapter lifecycle (`onReady`, `onUnload`, `onStateChange`, `onMessage`), cloud polling with fallback backoff, apply routing |
| `lib/oj-client.js` | OJ cloud client: OWD5 login / GroupContents / EnergyUsage, OCD5 UpdateThermostat / FlashThermostat, re-login on 401/403 |
| `lib/cloud-push.js` | Live updates of the cloud (SignalR hub as server-sent events): connection with backoff, takes over measured values, asks for a poll on other changes |
| `lib/http-client.js` | Small HTTP client on Node's built-in `fetch` with axios-like responses and errors (`err.response.status`) |
| `lib/objects.js` | Object tree: groups, thermostat devices, channels, states, apply folders |
| `lib/writers.js` | Writes cloud values into the thermostat states (incl. schedule and energy) |
| `lib/apply-handlers.js` | Cloud writes for the `apply.<mode>.apply` buttons |
| `lib/time.js`, `lib/util.js` | Thermostat-local time strings, unit conversion, `safeId` |
| `lib/device-manager.js` | Device Manager UI (`@iobroker/dm-utils`) |
| `lib/active-setpoint.js` | Keeps `setpoint.active` (setpoint of the current regulation mode: comfort/manual/vacation/frost protection from their states, eco 20 °C and boost 35 °C fixed (confirmed on OWD5); in schedule mode the current event, `day1` = Monday – confirmed) up to date, debounced |
| `lib/dm-actions.js` | Functions of the Device Manager cards: one icon per function with its dialog / confirmation, writes through the apply concept |
| `lib/dm-indicators.js` | Live status indicators of the Device Manager cards and toolbar (SVG icons, read states directly) |
| `lib/icons.js` | SVG icon paths and colours shared by the Device Manager indicators and the web component |
| `lib/web-components.js` | Backend of the web component: thermostat list for its settings (`getThermostats`) |
| `lib/help.js` | Answer to the message `help` for agents (MCP): states and apply folders |
| `lib/health.js` | Answer to the message `getHealth` (admin system health): conditions only the adapter knows, from `this._health` in `main.js` and the local gateway |
| `lib/stateUsages.js`, `lib/stateUsagesCollector.js` | Answer to `getStateUsages` (admin objects tab "Used in") and the collector js-controller starts while the instance is stopped (`common.stateUsagesCollector`) |
| `src-webcomponents/` | Web component source (browser ESM); `npm run build` bundles it into `admin/webcomponents/` – commit the built bundle. `common.webComponents` in `io-package.json` lists plain manifest paths: devices 4.4 ignores the object short form, so don't run `iob-web-components sync-io-package` |
| `src-webcomponents/tile.js` | Look of the tile, history and detail dialog. The same file in grohe-smarthome, schlueter-thermostat and smartthings-local: copy every change to the others |
| `admin/webcomponents/*` | Web component manifest (source, hand-written), icon and built module |
| `lib/offline-notice.js` | When a thermostat is reported as offline / online: waits for the grace time of the local connection, one message per outage |
| `lib/notificationManager.js` | Push notifications (Telegram, Pushover, …) |
| `lib/systemNotification.js` | Notifications of the ioBroker notification system (scope and categories in `io-package.json` → `notifications`) |
| `lib/local-manager.js` | Local control: glue between the gateway and the adapter (config, states, persistence, local apply, energy estimate) |
| `lib/local/gateway.js` | Gateway core: TLS server, links, login detection, relay, local answering, commands with acknowledgement, pass-through |
| `lib/local/handler-wg4.js`, `lib/local/handler-wd5.js` | Device handlers per thermostat series (login, answers, decoding, commands) |
| `lib/local/protocol.js`, `lib/local/wd5.js` | Field layout of the device protocol (WG4 / WD5) |
| `lib/local/upstream.js` | Connection to the vendor gateway: resolving, certificate pin, connect |
| `lib/local/protobuf.js`, `lib/local/net.js`, `lib/local/cert.js` | Protobuf wire format and framing, network helpers, self-signed certificate |
| `test/testLocalGateway.js` | Unit tests of the local gateway (simulated thermostat and vendor gateway over real TLS) |
| `admin/jsonConfig.json`, `admin/i18n/*.json` | Admin UI and its translations |
| `docs/en/README.md`, `docs/de/README.md` | User documentation |
| `docs/images/*.svg` | Indicator icons used in the docs, generated from `lib/dm-indicators.js` (`icon()`); regenerate when icons change |
| `README.md` | Overview and changelog |
| `io-package.json` | Adapter metadata, `native` defaults, `news` (maintained by the release script) |

## Code structure

- **Modular:** keep `main.js` focused on the adapter lifecycle and wiring. New self-contained logic goes into its own module under `lib/`. The local gateway hooks into `main.js` only at a few points (start/stop, serial registration, local apply, skip set for cloud writes); keep it that way.
- **Testable modules:** inject dependencies instead of reaching into the adapter. `lib/local/*` must work without ioBroker (no `@iobroker/adapter-core` at module load; `local-manager.js` requires it lazily).
- **Cloud access only through `OJClient`.** It uses `lib/http-client.js` (built-in `fetch`); don't add axios or call `fetch` directly from `main.js`.
- **Timers:** in the adapter use `this.setTimeout` / `this.clearTimeout` and clear them in `onUnload`. Modules under `lib/local/` take their timers from `lib/local/timers.js`: the adapter's (passed as `timerHost`), Node's without a host (tests) or while the adapter refuses new timers during unload. They must still clear every timer in `stop()` / when a link closes.
- **Time:** the cloud expects thermostat-local times without `Z` (`YYYY-MM-DDTHH:MM:SS`), using the thermostat's `TimeZone` in seconds (`lib/time.js`). Device protocol times are seconds since 2000-01-01 UTC; WD5 end times are thermostat-local date/time structs.
- **Units:** cloud temperatures are 1/100 °C. On the device protocol, setpoints are 1/200 °C, measured temperatures and schedule temperatures 1/100 °C. Convert at the edge; states are always °C.
- **Error handling:**
  - A failing thermostat must not abort the poll of the others.
  - A failing optional request (energy, …) must not break the core states.
  - Keep the last known value instead of writing 0 or empty values.
  - Writes are blocked while a thermostat is offline (cloud), unless it is connected locally.
- **Polling:** the poll interval (min 10 s) doubles up to 1 h on errors or when all thermostats are offline, then falls back to 12:00/00:00. Every new cloud request must fit this strategy; never retry in tight loops.
- **Live updates (`cloudPush`):** `CloudPush` connects to `<OWD5 host>/ocd5notification` and backs off up to 1 h. Pushed changes lead to one shared poll, at most every 10 s (`_pollSoon()`); the regular interval stays. Locally connected thermostats are ignored. Connecting is confirmed on our live cloud account; the message fields are reported, **not yet confirmed**.
- **`FlashThermostat`, `SensorAppl`, `OpenWindow`, `AdaptiveMode`:** flashing works and our live cloud account reports the three fields. The sensor numbers (1 room and floor, 3 floor, 4 room) are reported, **not yet confirmed**. Whether `OpenWindow` is the setting or an open window detected right now is unknown.
- **Secrets:** never log passwords, session ids or e-mail addresses. The password is in `encryptedNative`. A WG4 login contains the account e-mail: `describe()` names it "login" and never shows it. The gateway's private key lives in the instance data directory with mode `0600`. The vendor certificate pin is a public fingerprint, not a secret.
- **Style:**
  - Match the surrounding code: tabs, single quotes, JSDoc on methods.
  - Comments explain *why*, not *what*.
  - Code, comments, log messages and commit messages are in English.

## Local control (beta)

- **Modes:** `off` (cloud only; warn if the DNS record still points here), `relay` (recommended: frames pass through to the vendor gateway, decoded on the way; answers locally if the vendor gateway is unreachable), `local` (the adapter answers the thermostat; app/cloud show it offline).
- **One state structure:** local values go into the **same** thermostat states as the cloud values (`MAIN_STATES` in `local-manager.js`). While a thermostat is connected locally, those states come from the local connection and the cloud poll skips them (`localStateIds()` → `skip` in `writeThermostatStates`). Don't add separate `local.*` states per thermostat. Gateway status lives in `info.local*`.
- **Field numbers** only in `protocol.js` (WG4) and `wd5.js` (WD5). The gateway core must not know any field number besides sequence/acknowledgement.
- **New thermostat series:** add a handler implementing the interface documented at the top of `gateway.js` and register it in `LocalGateway.handlers`. Don't branch on the series inside the core.
- **Never break a working connection:** decoding errors are logged, the frame is still relayed. Unknown framing falls back to byte-for-byte pass-through. Relay mode never refuses a thermostat because of an unknown serial.
- **Silent vendor gateway:** in relay mode every message that wants an answer starts a timer (`answerTimeoutMs`: WD5 20 s, WG4 6 s); any data from the vendor stops it. If it expires, the link is answered locally without closing it, and the relay is retried after 5 min (`SILENT_RETRY_MS`), only with an answered login. The timing of the thermostats (WD5 gives up after about 90 s, WG4 after about 25 s) is reported by users, not captured here. Every `_close()` gets a reason for the "is offline" log line.
- **Commands** are built exactly like the vendor gateway's (WD5: last vendor state as template), are acknowledged by the thermostat (wait 40 s, a late answer within 60 s still updates the states), never queued for later, and fall back to the cloud on failure. The acknowledgement of an own command is not passed on to the vendor gateway.
- **Protocol knowledge comes from real traffic.** Before changing decoding or commands, get debug logs (`Thermostat (…)` / `Vendor gateway (…)` lines) from a real device and add the captured frames to the tests. Document what is confirmed and what is assumed.
- **Confirmed on a real OWD5 (firmware 1013W220):** relay, local-only, decoding of heartbeat/state/schedule, local commands schedule, manual, comfort, boost, eco, frost protection (relay; only the mode is set to 6, like eco, the setpoint is 5 °C) and vacation. Vacation temperature is kept as the device has it (the cloud ignores `VacationTemperature`; the app offers none). A vacation that has begun sets mode 4 at once (observed); disabling a running vacation sets the schedule (assumed). Relay without internet (observed): the thermostat drops the dead link after about a minute, reconnects and is answered locally; a heartbeat sent while unanswered carried `4=6`, so any `4>0` is answered. Once the vendor gateway answers again (retried every 60 s, never while a command awaits its acknowledgement), the thermostat is reconnected and relayed. Heating comes from heartbeat 6.5 (compared with a power meter on 1013W213). 6.4 is not a heating flag: 0 while heating on 1013W213, mostly equal to 6.5 on our 1013W220 but also 1 while 6.5 was 0 (floor 32.5 °C, room below its setpoint – perhaps demand vs. relay), 3 on other devices (long heat-up on 1013W213, floor off on 1013W220); it is only a fallback if 6.5 is missing, and only 1 counts. The cloud energy value is whole heating minutes × the load from 7.17, which the local estimate matches; the reported load can be a few percent above the real one (4010 W reported, 3900 W measured), and counting whole heartbeats gave about 3 % more heating time than a power meter. Weekly schedule command (captured from the vendor gateway, 1013W220): `1=<seq> 4=1 8={1 time, 2 whole week, 3=0}`, acknowledged with `1=<seq> 3=1`; our own schedule command reproduces the capture byte for byte (`apply.scheduleProgram`, local only, no cloud fallback) and was acknowledged by the real OWD5 in relay mode; the thermostat sends no schedule upstream afterwards, so after the acknowledgement the link is closed and the schedule uploaded on the next connection is compared (`_startReadback()` in `local-manager.js`, active events only, in the background; confirmed in relay mode: back after 6 s, schedule uploaded right after the login; users reported 33–46 s); also whether the app/cloud shows the new week is not confirmed yet. Not confirmed: frost protection via the cloud, name changes, summer time (time zone 7200?).
- **Several thermostats:** supported by design (one link per serial, one DNS record, per-serial states and commands) and covered by a unit test, but **not yet verified on a real multi-device system**. When a second device is available, verify: both connect and map to the right devices, commands reach only their device, one disconnecting leaves the other local, and all devices query the same gateway hostname (relay forwards to one configured host; the thermostats send no SNI).
- **No references** to third-party projects or repositories in code, docs, commits or PRs.

## States and objects

- Create states with `ensureState` / `ensureContainer` (`lib/objects.js`) or `safeSetObjectNotExists`; write with `safeSetState`. Use proper ioBroker roles (`value.temperature`, `indicator.working`, `value.energy`, …).
- Hierarchy: `groups` (folder) → `<GroupId>` (folder) → `thermostats` (folder) → `<ThermostatId>` (device) → channels → states. Channels must not contain devices.
- **Apply concept:** user writes go only through `apply.<mode>.*`; values are stored with `ack: true`, only pressing `apply.<mode>.apply` sends data. React only to `ack: false` in `onStateChange`.
- Renaming or removing states breaks users' scripts and visualisations. Avoid it, or document it clearly in the changelog and migrate/clean up automatically (delete only objects that exist, once per start).

## Tests and checks

Run all of these before every commit or push. They must pass:

```bash
npm run lint      # Oxlint + Oxfmt (must be free of errors; `npm run format` for formatting)
npm run check     # TypeScript check of the JSDoc types (tsc, must report no errors)
npm test          # unit tests + package tests
```

- Oxlint, Oxfmt and TypeScript 7 come with `@iobroker/ox-config` (configs: `oxlint.config.mts`, `oxfmt.config.mts`). Don't add `typescript`, ESLint or Prettier as own dependencies.
- TypeScript 7 reads JSDoc strictly: `{object}` has no properties (use the real type, e.g. `ioBroker.Adapter`), a constant needs `typeof` (`keyof typeof MODES`), a class from `require` needs `InstanceType<typeof Message>`.
- `npm run check` covers `main.js`, `lib/` and the tests (with mocha types). Fix type errors with JSDoc casts (`/** @type {…} */ (value)`) instead of disabling the check.
- Every new module or bug fix gets unit tests. Put them under `test/` as `test/test<Name>.js` (picked up by `npm run test:js`; files under `lib/` are shipped to users). Use `node:assert/strict` or chai.
- Tests must not use the network or real credentials. Mock `OJClient` / the adapter; for the local gateway use the simulated thermostat and vendor gateway on loopback (`allowLocalUpstream: true`).
- CI runs the unit tests through the script `test:unit` (the name the ioBroker test action looks for; it calls `test:js`). Don't remove it, the action skips missing scripts silently.
- Integration tests (`npm run test:integration`) run in CI on Node 22/24/26 for Linux, Windows and macOS.

### Definition of done

- Run the checks above yourself. Do not report success without running them, and report failures honestly.
- For bigger changes, also run the ioBroker repository checker in the project folder (needs network access):

```bash
npx @iobroker/repochecker https://github.com/patricknitsch/ioBroker.schlueter-thermostat --local
```

## Documentation

Every user-visible change needs:

1. **Changelog entry in `README.md`** under the `### **WORK IN PROGRESS**` heading. If the heading doesn't exist yet, add it directly below the placeholder comment in the `## Changelog` section.
   - Format: `* (patricknitsch) <short description in English>`.
   - Don't edit released versions, and don't edit `io-package.json` `news` or the version numbers. The release script (`npm run release`) does that.
2. **Docs in both languages**, `docs/en/README.md` **and** `docs/de/README.md`. Keep them in sync, short and user-oriented (tables and icons rather than long text; technical details belong here, not in the user docs):
   - new or changed states
   - modes and setup of local control (including the confirmed WD5 status)
   - polling / fallback strategy
   - notifications
3. **Translations:** new admin texts go into all files under `admin/i18n/` (`npm run translate` helps).
4. **Config:** new options need a default in `io-package.json` `native` and an entry in `admin/jsonConfig.json`.

## ioBroker rules

ioBroker changes faster than your training data: where this file contradicts what you remember, this file wins. When you are not sure, read the linked documentation (see [References](#references)) instead of guessing. Keep this file up to date when the project structure changes.

### Never without an explicit request of the user

- Create a release, change the version, edit `common.news`, create git tags or publish to npm. npm versions cannot be reused.
- Rename the adapter or change `common.name`. The name cannot be changed after the first release.
- Add the adapter to the ioBroker repositories (latest/stable), post in the forum, or open or comment on issues. Pull requests follow [Git and pull requests](#git-and-pull-requests).
- Weaken checks to make them pass: no new `eslint-disable`, `@ts-ignore` or `any` casts, no skipped tests, no changes of the CI workflow as a workaround. Fix the cause. Existing ones stay unless the task is about them.
- Rewrite or reformat code that is not part of the task.
- Commit secrets: no API keys, passwords, tokens or personal data in code, tests, fixtures, logs or commits.

### Names and language

- The README is in English too. Other languages only come from the translation files.
- Minimum Node.js version is 22 (`engines` in `package.json`). Do not use APIs that are newer.
- Object IDs: use stable IDs (serial numbers, device IDs), not display names that the user can change. A dot separates hierarchy levels and must not appear inside a part. Clean IDs built from external data with `name.replace(this.FORBIDDEN_CHARS, '_')` and prefer `A-Za-z0-9-_`.

### io-package.json and package.json

- Keep `common.dependencies` (`js-controller`) and `common.globalDependencies` (`admin`) as `>=` versions. Never add `iobroker.js-controller` or `@iobroker/plugin-sentry` as npm dependencies.
- Every config option needs a default value in `native`. Passwords, tokens and API keys go into **both** `encryptedNative` and `protectedNative`; js-controller decrypts them into `this.config` automatically.
- Keep `common.connectionType`, `common.dataSource` and `common.tier` correct when the adapter changes.
- Validate against the [io-package.json schema](https://raw.githubusercontent.com/ioBroker/ioBroker.js-controller/master/schemas/io-package.json).

### Objects and states

- Structure: `device` > `channel` > `state`, `folder` for other grouping. Create the parent objects before their children. A state is always a leaf, never a parent.
- In new code, create objects with `setObjectNotExistsAsync()` and change parts of them with `extendObjectAsync()`. Do not use `setObject()` on existing objects: it overwrites what the user configured (custom settings, history, names). `createState()`, `createChannel()` and `createDevice()` are deprecated.
- Every state needs `common.name`, `common.type`, `common.role`, `common.read` and `common.write`, plus `unit`, `min`, `max` and `states` where they apply.
- Use the most specific [state role](https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/stateroles.md), never the generic `state` when a specific role exists. `value.*`, `indicator.*` and `sensor.*` are read-only (`write: false`); `level.*` and `switch.*` are writable; `button` is write-only (`read: false`).
- `ack`: values from the device or service are written with `ack: true`. A change with `ack: false` is a command from the user or a script: react only to it, send the command, then write the confirmed value with `ack: true`. Never write commands with `ack: true`.
- Write a state only when its value changed, e.g. with `setStateChangedAsync()`.
- Keep `info.connection` (role `indicator.connected`, in `instanceObjects`) up to date.
- Delete the adapter's own objects that no longer exist on the device or service (`delObjectAsync(id, { recursive: true })`).
- See the [object schema](https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/objectsschema.md) for all object types and their properties.

### Adapter code

- Talk to ioBroker only through the adapter object of `@iobroker/adapter-core`: no direct access to the databases or to the files of the ioBroker installation.
- `onUnload(callback)` must stop all timers, close all connections, sockets and servers, and call `callback()` in every case (`try`/`finally`). It must finish quickly.
- Never call `process.exit()`, use `this.terminate()`.
- Use `async`/`await`. No synchronous file or network I/O while the adapter runs. Handle every rejected promise: unhandled rejections crash the adapter.
- Logging: `info` only for important events (start, connected, disconnected), details with `debug`. An error message says what failed and what the user can do. Never log passwords or tokens, not even with `debug`. Do not repeat the same error in every polling cycle.
- Polling: never more often than the data changes, the interval comes from the config with a sensible minimum. Schedule the next poll with `this.setTimeout()` after the current one has finished, so requests cannot pile up. Back off on errors and respect the rate limits of the API.
- HTTP requests: use the built-in `fetch()` through `lib/http-client.js` (axios-like responses and errors). Do not add axios. Never use the deprecated `request` package.
- Files: store data in `utils.getAbsoluteInstanceDataDir(this)` or in the ioBroker file storage (`this.writeFileAsync()`). Never write into the adapter's own directory, it is replaced on every update.
- Messages (`common.messagebox`): answer with `this.sendTo(obj.from, obj.command, result, obj.callback)` and keep the [`help` message for AI agents](https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/adapterhelp.md) (`lib/help.js`) up to date.

### Dependencies

- Keep dependencies few and maintained, prefer Node.js built-ins. Runtime packages go into `dependencies`, everything else into `devDependencies`.
- Add packages with `npm install <package>` so `package-lock.json` stays in sync, and commit both files.
- Do not upgrade major versions of `@iobroker/*` packages, TypeScript or Oxlint / Oxfmt as a side effect of another task.

### README

- `README.md` is in English: what the adapter does, which devices or services it supports, the configuration and the most important states. Do not explain how to install from npm or GitHub; users install adapters through admin.
- Keep `## Changelog` and `## License` as the last sections.

### Typical mistakes of AI agents in ioBroker adapters

- Writing `io-package.json`, the CI workflow or the Oxlint configuration from memory instead of keeping the existing files.
- `role: 'state'` everywhere, states without `type`, `read` or `write`, states created below other states, missing parent objects.
- Ignoring `ack`, or writing commands with `ack: true`.
- `setObject()` on every start, which deletes the user's settings of the object.
- Global `setTimeout()`/`setInterval()` that keep running after the adapter stopped, `process.exit()`.
- Passwords in plain text in `native` or in the log.
- A settings page in HTML when jsonConfig is used, languages hard-coded in the UI.
- Logging every polling cycle with `info`.
- A missing or outdated `info.connection`.
- Unsanitized object IDs from external data.
- Inventing APIs of js-controller, admin or `@iobroker/*` packages instead of looking them up.

### References

- Adapter development: https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/adapterdev.md
- Best practices: https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/bestpractices.md
- State roles: https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/stateroles.md
- Object schema: https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/objectsschema.md
- jsonConfig: https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/adapterjsonconfig.md
- `help` message for AI agents: https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/adapterhelp.md
- Review checklist for new adapters: https://github.com/ioBroker/ioBroker.repositories/blob/master/REVIEW_CHECKLIST.md
- Repository checker: https://github.com/ioBroker/ioBroker.repochecker
- Testing: https://github.com/ioBroker/testing
- Dev server: https://github.com/ioBroker/dev-server
- Release script: https://github.com/AlCalzone/release-script

## Git and pull requests

- Branch from the current `main`. Never commit to `main` directly. Work on a feature branch (`feat/…`, `fix/…`, `chore/…`).
- When the work is done and all checks pass, push the branch and **open the PR automatically**, without asking first.
- PR title: short and fitting, **at most two words**, e.g. `Local Gateway`, `Energy Fix`.
- PR description: summary and test plan; use `Refers to #<issue>`, never a closing keyword.
- One topic per PR. Describe in the PR what changed, why, and how it was tested, including whether it was tested against the live cloud and/or a real thermostat (and in which local mode).
- Keep commit messages descriptive, in English, imperative mood.
- Push only after the checks above are green.
