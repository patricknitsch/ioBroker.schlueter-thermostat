# Older changes
## 0.11.0 (2026-12-14)
* (patricknitsch) Documentation: OWD5 URL, customer ID and device gateway (hostname, port) for each app / region (Schlüter, OJ Microline, SWATT, Microtemp, WG4 North America)
* (patricknitsch) Thermostats going offline / online, lost or restored local connections, cloud connection loss and local control warnings are shown in the ioBroker notifications (bell in the admin, forwarded by notification-manager); can be switched off in the settings
* (patricknitsch) Settings `apiKey` and `localUpstreamPin` renamed to `appKey` and `localUpstreamFingerprint` (values are public, not secrets); existing values are migrated automatically on the first start
* (patricknitsch) Removed the "in testing" notes of local control from the settings, the log and the documentation
* (patricknitsch) Cloud requests use the built-in `fetch` of Node.js instead of axios (one dependency less). Behind a proxy, set `NODE_USE_ENV_PROXY=1` in addition to `HTTPS_PROXY` (Node.js 22.21+ / 24+); the adapter warns if it is missing

## 0.10.2 (2026-12-10)
* (patricknitsch) New state `unreachable` (role `indicator.maintenance.unreach`) for vis and iot, the inverse of `online`

## 0.10.1 (2026-12-04)
* (patricknitsch) Device Manager: small cards as in the Shelly adapter, every function under its own icon with a small dialog, compact info view
* (patricknitsch) The active mode is shown in green, in the Device Manager and in the web component
* (patricknitsch) Web component in the new design of the Device Manager card: small values, one icon per function with its own dialog, info list
* (patricknitsch) Fix repository checker warning W5042: the web component build script moved to `scripts/` (refers to #133)
* (patricknitsch) AI agents (MCP) can ask the adapter for help: it describes its states and how to control the thermostats
* (patricknitsch) Updated test dependencies so that the automatic tests run again (refers to #130)
* (@GermanBluefox) The used gateway port is reported to js-controller 8, which warns when a port is used twice

## 0.10.0 (2026-11-27)

- (patricknitsch) Local control (WD5): heating status read from the field that follows the heating on all known firmware; on firmware 1013W213 `heating` stayed off locally and the local energy estimate stayed at 0
- (patricknitsch) Repository checker findings: local control settings translated into all admin languages, `@types/mocha` removed (part of `@iobroker/testing`), Dependabot also watches `src-webcomponents`
- (patricknitsch) Local control: the gateway uses the adapter's timers (cleared by ioBroker on unload) instead of plain Node timers
- (patricknitsch) Local control (WD5): edit the weekly schedule under `apply.scheduleProgram` (filled with the schedule the thermostat reports) and send it locally with `apply.scheduleProgram.apply`
- (patricknitsch) Web component: pages Overview / Times / Schedule; the mode is chosen from a list (the mode buttons were hidden on small cards); the weekly schedule can be edited and sent
- (patricknitsch) Device Manager: action "Weekly schedule" opens a page with a tab per day to edit and send the schedule

## 0.9.0 (2026-11-19)

- (patricknitsch) Web component `iob-schlueter-thermostat-card` (ioBroker web-components): thermostat card in the look of the Device Manager with temperatures, status and controls, usable in vis-2, devices, admin and other hosts
- (patricknitsch) Update Dependencies

## 0.8.0 (2026-11-14)

- (patricknitsch) Add Node.js 26 in test-and-release.yml
- (patricknitsch) Update Dependencies
- (patricknitsch) Change icon from png to jpg
- (patricknitsch) Add experimental local control (BETA): own device gateway with relay and local-only mode, see docs
- (patricknitsch) Remove the legacy cleanup (option "Legacy Cleanup"); no longer needed since 0.5.2
- (patricknitsch) Docs: DNS redirect via CNAME
- (patricknitsch) Local control: DNS check button, DNS check on start and warning when no thermostat connects
- (patricknitsch) Device Manager: live status indicators on the cards (heating, temperatures, mode, vacation, energy, connection) and in the instance toolbar
- (patricknitsch) Device Manager: compact single-page controls with thermostat and serial number; information tab removed
- (patricknitsch) New state setpoint.active (setpoint of the current mode, in schedule mode of the current event), shown on the Device Manager card
- (patricknitsch) Notifications when the local connection of a thermostat is lost / restored
- (patricknitsch) Default customer ID is 3 for new instances

## 0.7.4 (2026-06-05)

- (copilot) Fixes for Repo Checker

## 0.7.3 (2026-05-25)

- (copilot) Fixes for Repo Checker

## 0.7.2 (2026-05-23)

- (copilot) Add Icons for Notifications

## 0.7.1 (2026-05-21)

- (copilot) Modify notification manager to work with instances
- (copilot) Update Dependencies

## 0.7.0 (2026-05-14)

- (claude) Add Notification Manager

## 0.6.3 (2026-05-14)

- (patricknitsch) Update Icon and Online State automatically when Folder exists

## 0.6.2 (2026-05-14)

- (patricknitsch) Fix Header Style when Device is offline
- (patricknitsch) Add Icon and Online State on each Thermostat
- (patricknitsch) Update Readme and Doc

## 0.6.1 (2026-05-09)

- (patricknitsch) Add Measurement in DM Info
- (patricknitsch) Update Admin Dependency >= 7.6.23 for Device Manager
- First Important Note: From 0.5.3 to 0.6.X the Sensor Overview is removed but visible. Thats a Bug from js-controller and should be fixed with 7.1.3
- Second Important Note: If you come from 0.5.3 you'll need to re-enter your API key because of removed Encryption. Use from Doc.

## 0.6.0 (2026-05-08)

- (copilot) Integrate Adapter in ioBroker Device Manager
- (copilot) Remove Tab
- (patricknitsch) Removed Encryption and Protection from Api-Key because it's a global key --> fill in ApiKey again after Update

## 0.5.3 (2026-05-03)

- (copilot) Adapter requires node.js >= 22 now
- (copilot) Update Dependencies

## 0.5.2 (2026-03-20)

- (patricknitsch) Update Readme
- (patricknitsch) Fix Issues from RepoChecker

## 0.5.1 (2026-03-18)

- (copilot) Fix issue with configuration button in Tab

## 0.5.0 (2026-03-17)

- (copilot) Add control panel with green theme, i18n (DE/EN), live status banner, quick modes, temperature control, vacation, schedule viewer and configuration button
- (copilot) Status banner now shows energy consumption for today (kWh)
- (copilot) Instance selector removed — instance is auto-detected from the `?instance=N` URL parameter passed by Admin 7

## 0.4.3 (2026-03-06)

- (patricknitsch) Fix adapter type in io-package.json

## 0.4.2 (2026-03-06)

- (claude) Fixed object hirarchy
- (patricknitsch) Update Readme

## 0.4.1 (2026-02-26)

- (patricknitsch) Update Packages and Workflow

## 0.4.0 (2026-02-11)

- (claude) Fallback if Devices or Cloud offline

## 0.3.2 (2026-01-31)

- (patricknitsch) Update from git to https

## 0.3.1 (2026-01-31)

- (patricknitsch) Add Mode Frost Protection
- (patricknitsch) Show Enum instead of Regulation Number

## 0.3.0 (2026-01-31)

- (patricknitsch) Update Readme
- (patricknitsch) Verify Polling if Thermostat give no Response
- (patricknitsch) Complete Refactoring to handle functions better
- (patricknitsch) encrypt all sensitive credentials -> Relogin necessary
- (patricknitsch) Code Fixing for latest repo

## 0.2.4 (2026-01-28)

- (patricknitsch) Change Format of Times

## 0.2.3 (2026-01-28)

- (patricknitsch) Catch wrong values for Temperature and Regulation Mode

## 0.2.2 (2026-01-28)

- (patricknitsch) Update setStates for ComfortMode
- (patricknitsch) More Debugging

## 0.2.1 (2026-01-28)

- (patricknitsch) Fix JsonConfig

## 0.2.0 (2026-01-28)

- (patricknitsch) add automatic Refresh of Token after Error 403
- (patricknitsch) fix max Value of Regulation Mode to 9 for error preventing
- (patricknitsch) improve Handling of Mode Settings

## 0.1.1 (2026-01-28)

- (patricknitsch) updated Readme

## 0.1.0 (2026-01-28)

- (patricknitsch) initial release
- (patricknitsch) fetch data and write in Datapoints
- (patricknitsch) functional version with Energy and settable functions

[Older changelogs can be found there](CHANGELOG_OLD.md)
