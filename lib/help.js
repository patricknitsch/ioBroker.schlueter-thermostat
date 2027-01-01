'use strict';

/**
 * Answer to the message "help" (common.supportedMessages.help): what agents (MCP) need to know to read and control this instance through its states. It only reads.
 *
 * @param {string} namespace instance, e.g. schlueter-thermostat.0
 * @param {{ pollIntervalSec?: number|string, localMode?: string, localAllowCommands?: boolean }} [config] instance settings
 * @returns {{ help: string, commands: { command: string, write: boolean }[] }} answer of the message
 */
function getAdapterHelp(namespace, config = {}) {
	const raw = Number(config.pollIntervalSec);
	const interval = Math.max(10, Math.trunc(Number.isFinite(raw) ? raw : 60));
	const localMode = ['relay', 'local'].includes(String(config.localMode)) ? String(config.localMode) : 'off';
	const localHelp =
		localMode === 'off'
			? 'Local control is off: all values come from the OJ cloud and every apply goes to the cloud.'
			: `Local control is in mode "${localMode}" (beta). connection of a thermostat says whether its values come from
  the cloud or locally (relay / local). ${namespace}.info.localConnected lists the locally connected thermostats.
  Applies go ${config.localAllowCommands ? 'over the local connection when the thermostat is connected locally, else to the cloud' : 'to the cloud ("Send commands locally" is off)'}.${localMode === 'local' ? ' In mode "local" the cloud never reaches the thermostat, so an apply only works while it is connected locally.' : ''}`;
	const T = `${namespace}.groups.<groupId>.thermostats.<thermostatId>`;
	return {
		commands: [
			{ command: 'help', write: false },
			{ command: 'getHealth', write: false },
			{ command: 'getStateUsages', write: false },
			{ command: 'getThermostats', write: false },
			{ command: 'checkLocalDns', write: false },
		],
		help: `ioBroker.schlueter-thermostat reads and controls Schlüter DITRA-HEAT / OJ Microline floor heating thermostats
through the OJ cloud and, optionally, a local connection on the LAN.

Commands (sendTo ${namespace})
- help {}: this text; answer { help, commands }, commands lists { command, write } entries.
- getHealth {lang?}: what is wrong that only the adapter knows (cloud login incomplete or rejected, local gateway
  not running, relay without vendor gateway, no thermostat at the local gateway, thermostats sent here by a stale
  DNS record); answer [{ check, severity, title, message, ... }], empty when all is well. Admin asks it for the page
  "System health".
- getStateUsages {ids?, lang?}: foreign states the settings use (the Synology Chat state of the notifications);
  answer { version: 1, usages: [{ id, access, where, link }] }. Admin asks it for the objects tab.
- getThermostats, checkLocalDns and the Device Manager messages (dm:*): for the settings, not for agents.
Read and control the thermostats through the states below.

Finding a thermostat
- Each thermostat is a device object ${T}. Its common.name is the thermostat name from the app.
- ${namespace}.info.connection is true while the cloud answers. online of a thermostat tells whether it is
  reachable. The cloud is polled every ${interval} s (less often after errors or when all thermostats are offline);
  with live updates (setting cloudPush) changes in the cloud usually arrive within seconds.
- ${localHelp}

Read-only states (below ${T}; temperatures in °C)
- online (unreachable is its inverse), heating (true while the floor heats), info.connection (cloud, relay or local),
  info.thermostatName, info.softwareVersion. From the cloud: settings.sensorType (1 room and floor, 3 floor, 4 room),
  settings.openWindow, settings.adaptiveMode.
- regulationMode: 1 schedule, 2 comfort, 3 manual, 4 vacation, 6 frost protection, 8 boost, 9 eco.
- temperature.room, temperature.floor. setpoint.active is the setpoint of the current mode; setpoint.manual,
  setpoint.comfort, setpoint.frostProtection.
- endTime.comfort, endTime.boost (thermostat-local time YYYY-MM-DDTHH:MM:SS). vacation.enabled, begin, end,
  temperature.
- schedule.day1 (Monday) ... day7, each with event0 ... event5. energy.value0 ... (kWh from the cloud); with local
  control also energy.estimatedToday, energy.estimatedTotal and energy.loadWatts.

Writable states: the apply folders (write with ack false)
- A thermostat is changed only through ${T}.apply.<mode>. Write the values of the mode first (they are only
  stored), then write true to apply.<mode>.apply. Only that button sends something; it is set back to false.
- apply.schedule.apply: follow the weekly schedule (mode 1).
- apply.comfort.setpoint (12-35 °C) and apply.comfort.durationMinutes (1-1440), then apply.comfort.apply: comfort
  temperature for that time (mode 2).
- apply.manual.setpoint (12-35 °C), then apply.manual.apply: hold that temperature (mode 3).
- apply.boost.durationMinutes (1-1440), then apply.boost.apply: full heating (35 °C) for that time (mode 8).
- apply.eco.apply: eco mode with 20 °C (mode 9).
- apply.frostProtection.apply: frost protection with 5 °C (mode 6), until another mode is chosen.
- apply.vacation.enabled (true / false), apply.vacation.begin and apply.vacation.end (YYYY-MM-DD), then
  apply.vacation.apply. The vacation temperature is the one set in the thermostat (5 °C); the cloud ignores
  apply.vacation.temperature.
- apply.flash.apply: let the display flash for 10 s to find the thermostat (cloud only).
- apply.name.value, then apply.name.apply: rename the thermostat.
- apply.scheduleProgram.day<N>.event<M>.time (HH:MM), .temperature (°C) and .active, then
  apply.scheduleProgram.apply: send the whole weekly schedule. Only with local control (WD5 connected locally,
  "Send commands locally" on); otherwise the apply fails. Active events of a day must be in ascending order.
  Afterwards the thermostat reconnects (offline up to 90 s) and schedule.* shows the schedule it really kept.

How to act
- Match the thermostat by common.name and check online and ${namespace}.info.connection before an apply: writes are
  blocked (log warning, button set back to false) while the thermostat is offline and not connected locally, or
  the cloud is not reachable.
- After an apply, read regulationMode and setpoint.active again; with the cloud they change with a live update or at
  the next poll, not at once. A local command can take up to 40 s.
- Do not repeat an apply in a loop.
`,
	};
}

module.exports = { getAdapterHelp };
