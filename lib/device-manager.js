'use strict';
/* eslint-disable jsdoc/require-param */

const { DeviceManagement } = require('@iobroker/dm-utils');
const { safeId } = require('./util');
const { thermostatIndicators, instanceIndicators } = require('./dm-indicators');
const { ThermostatActions } = require('./dm-actions');
const GROUP_TO_THERMOSTATS_OFFSET = 2;
/** WD5: days 1 (Monday) … 7, six events each */
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const EVENTS = [0, 1, 2, 3, 4, 5];
/** Font size of the details: as small as the card values */
const INFO_FONT_SIZE = 12;
const MODE_TEXT = {
	1: { en: 'Schedule', de: 'Zeitplan' },
	2: { en: 'Comfort', de: 'Komfort' },
	3: { en: 'Manual', de: 'Manuell' },
	4: { en: 'Vacation', de: 'Urlaub' },
	6: { en: 'Frost protection', de: 'Frostschutz' },
	8: { en: 'Boost', de: 'Boost' },
	9: { en: 'Eco', de: 'Eco' },
};
const CONNECTION_TEXT = {
	cloud: { en: 'Cloud', de: 'Cloud' },
	relay: { en: 'Relay', de: 'Relay' },
	local: { en: 'Local', de: 'Lokal' },
};
const DAY_NAMES = {
	en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
	de: ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'],
};

/** Sensor the thermostat regulates with (settings.sensorType) */
const SENSOR_TEXT = {
	1: { en: 'Room and floor', de: 'Raum und Boden' },
	3: { en: 'Floor', de: 'Boden' },
	4: { en: 'Room', de: 'Raum' },
};

/** States of the details, relative to the thermostat; read when the details open */
const INFO_STATES = [
	'info.thermostatName',
	'online',
	'info.connection',
	'info.softwareVersion',
	'regulationMode',
	'endTime.comfort',
	'endTime.boost',
	'setpoint.active',
	'setpoint.manual',
	'setpoint.comfort',
	'setpoint.frostProtection',
	'temperature.room',
	'temperature.floor',
	'heating',
	'settings.sensorType',
	'settings.openWindow',
	'settings.adaptiveMode',
	'vacation.enabled',
	'vacation.begin',
	'vacation.end',
	'energy.value0',
	'energy.estimatedToday',
	'energy.loadWatts',
];

/** Device Manager integration for thermostat devices. */
class SchlueterDeviceManagement extends DeviceManagement {
	/** @returns {InstanceType<typeof ThermostatActions>} functions of the cards (one icon each), created on first use */
	get functions() {
		if (!this._functions) {
			this._functions = new ThermostatActions(
				this.adapter,
				deviceId => {
					const ids = this._parseDeviceId(deviceId);
					return ids ? this._prefix(ids.groupId, ids.thermostatId) : null;
				},
				(deviceId, context) => this._editSchedule(deviceId, context),
			);
		}
		return this._functions;
	}

	/** Forwards adapter message events to dm-utils message handling. */
	handleAdapterMessage(obj) {
		this['onMessage'](obj);
	}

	/** Returns generic instance metadata for the Device Manager. */
	getInstanceInfo() {
		return {
			...super.getInstanceInfo(),
			identifierLabel: {
				en: 'Serial number',
				de: 'Seriennummer',
			},
			smallCards: true,
			indicators: instanceIndicators(this.adapter.namespace, {
				local: this._localEnabled(),
				mode: String(this.adapter.config?.localMode || 'off'),
			}),
		};
	}

	/** @returns {boolean} local control (relay / local only) is enabled */
	_localEnabled() {
		const mode = this.adapter.config?.localMode;
		return mode === 'relay' || mode === 'local';
	}

	/** Loads thermostat devices for the current adapter instance. */
	async loadDevices(context) {
		const devices = await this.adapter.getDevicesAsync();
		const thermostatDevices = devices.filter(d => d._id.includes('.groups.') && d._id.includes('.thermostats.'));
		const addableDevices = thermostatDevices
			.map(device => ({ device, ids: this._extractIds(device) }))
			.filter(({ ids }) => !!ids.groupId && !!ids.thermostatId);
		context.setTotalDevices(addableDevices.length);
		const groupNameCache = new Map();

		for (const { device, ids } of addableDevices) {
			const { groupId, thermostatId } = ids;
			const dmDeviceId = this._toDeviceId(groupId, thermostatId);
			const groupName = await this._getGroupName(groupId, groupNameCache);
			const thermostatName = String(device.common?.name || `Thermostat ${thermostatId}`);
			const onlineState = await this.adapter.getStateAsync(
				`${this.adapter.namespace}.${this._prefix(groupId, thermostatId)}.online`,
			);
			const isOnline = onlineState?.val === true;
			// the icon of the active mode is green; the cards are reloaded after a mode change
			const modeState = await this.adapter.getStateAsync(
				`${this.adapter.namespace}.${this._prefix(groupId, thermostatId)}.regulationMode`,
			);

			context.addDevice({
				id: dmDeviceId,
				name: thermostatName,
				icon: `/adapter/${this.adapter.name}/schlueter-thermostat.jpg`,
				status: {
					connection: {
						stateId: `${this.adapter.namespace}.${this._prefix(groupId, thermostatId)}.online`,
						mapping: { true: 'connected', false: 'disconnected' },
					},
				},
				color: !isOnline ? '#fff' : undefined,
				backgroundColor: !isOnline ? '#f44336' : undefined,
				identifier: device.native?.serialNumber ? String(device.native.serialNumber) : undefined,
				manufacturer: 'OJ Electronics',
				model: 'OJ Microline WD5 (Wi-Fi)',
				indicators: thermostatIndicators(`${this.adapter.namespace}.${this._prefix(groupId, thermostatId)}`, {
					local: this._localEnabled(),
					mode: String(this.adapter.config?.localMode || 'off'),
				}),
				controls: [],
				// every function under its own icon, each with a small dialog
				actions: this.functions.list({ mode: modeState?.val }),
				hasDetails: true,
				group: {
					key: `group/${groupId}`,
					name: groupName,
				},
			});
		}
	}

	/**
	 * Returns the details: a compact info list (the functions are icons on the card).
	 *
	 * @param {string} deviceId device id in `groupId/thermostatId` format
	 */
	async getDeviceDetails(deviceId) {
		const ids = this._parseDeviceId(deviceId);
		if (!ids) {
			return { id: deviceId, schema: this._emptyDetailsSchema() };
		}
		const prefix = this._prefix(ids.groupId, ids.thermostatId);
		const obj = await this.adapter.getObjectAsync(prefix);
		const serial = obj?.native?.serialNumber ? String(obj.native.serialNumber) : '';
		/** @type {Record<string, ioBroker.StateValue | undefined>} */
		const values = {};
		for (const key of INFO_STATES) {
			const st = await this.adapter.getStateAsync(`${prefix}.${key}`);
			values[key] = st ? st.val : undefined;
		}
		return { id: deviceId, schema: this._detailsSchema(ids.thermostatId, serial, values) };
	}

	/** @returns {import('@iobroker/dm-utils').JsonFormSchema} empty details schema */
	_emptyDetailsSchema() {
		return { type: 'panel', items: {} };
	}

	/**
	 * Compact info list as in the Shelly adapter: every point bold with its value read when the view opens,
	 * its details small and dimmed below it. Points without a value are left out.
	 *
	 * @param {string} thermostatId thermostat number
	 * @param {string} serial serial number
	 * @param {Record<string, ioBroker.StateValue | undefined>} v values of INFO_STATES
	 * @returns {import('@iobroker/dm-utils').JsonFormSchema} schema
	 */
	_detailsSchema(thermostatId, serial, v) {
		const has = val => val !== null && val !== undefined && val !== '';
		const temp = val => (has(val) && Number.isFinite(Number(val)) ? `${Number(val).toFixed(1)} °C` : undefined);
		const bool = val => (has(val) ? (val === true || val === 'true' ? '✓' : '✗') : undefined);
		const kwh = val => (has(val) && Number.isFinite(Number(val)) ? `${Number(val)} kWh` : undefined);
		const text = val => (has(val) ? String(val) : undefined);
		const time = val => (has(val) ? String(val).replace('T', ' ').slice(0, 16) : undefined);
		const day = val => (has(val) ? String(val).slice(0, 10) : undefined);
		const mode = Number(v.regulationMode);
		const connection = String(v['info.connection'] || '');

		/** @type {Record<string, any>} */
		const items = {};
		/**
		 * @param {string} key item key
		 * @param {ioBroker.StringOrTranslated} label label
		 * @param {string | ioBroker.StringOrTranslated | undefined} data value, left out if undefined
		 * @param {boolean} [copy] value can be copied
		 */
		const point = (key, label, data, copy) => {
			if (data === undefined) {
				return;
			}
			items[key] = {
				type: 'staticInfo',
				label,
				data,
				addColon: true,
				size: INFO_FONT_SIZE,
				newLine: true,
				...(copy ? { copyToClipboard: true } : {}),
			};
		};
		/**
		 * @param {string} key item key
		 * @param {ioBroker.StringOrTranslated} label label
		 * @param {string | undefined} data value, left out if undefined
		 */
		const sub = (key, label, data) => {
			if (data === undefined) {
				return;
			}
			items[key] = {
				type: 'staticInfo',
				label,
				data,
				size: INFO_FONT_SIZE,
				style: { opacity: 0.7, paddingLeft: 12 },
				styleLabel: { fontWeight: 'normal' },
				newLine: true,
			};
		};

		point('thermostatId', { en: 'Thermostat', de: 'Thermostat' }, thermostatId, true);
		point('serial', { en: 'Serial number', de: 'Seriennummer' }, serial || undefined, true);
		point('name', { en: 'Name', de: 'Name' }, text(v['info.thermostatName']));
		point('online', { en: 'Online', de: 'Online' }, bool(v.online));
		point(
			'connection',
			{ en: 'Connection', de: 'Verbindung' },
			CONNECTION_TEXT[/** @type {keyof typeof CONNECTION_TEXT} */ (connection)] || text(v['info.connection']),
		);
		point('softwareVersion', { en: 'Software', de: 'Software' }, text(v['info.softwareVersion']));
		point(
			'regulationMode',
			{ en: 'Regulation mode', de: 'Regelmodus' },
			has(v.regulationMode) ? MODE_TEXT[/** @type {keyof typeof MODE_TEXT} */ (mode)] || String(mode) : undefined,
		);
		if (mode === 2) {
			sub('comfortEnd', { en: 'Comfort until', de: 'Komfort bis' }, time(v['endTime.comfort']));
		}
		if (mode === 8) {
			sub('boostEnd', { en: 'Boost until', de: 'Boost bis' }, time(v['endTime.boost']));
		}
		point('setpoint', { en: 'Setpoint', de: 'Sollwert' }, temp(v['setpoint.active']));
		sub('setpointManual', { en: 'Manual', de: 'Manuell' }, temp(v['setpoint.manual']));
		sub('setpointComfort', { en: 'Comfort', de: 'Komfort' }, temp(v['setpoint.comfort']));
		sub('setpointFrost', { en: 'Frost protection', de: 'Frostschutz' }, temp(v['setpoint.frostProtection']));
		point('roomTemperature', { en: 'Room temperature', de: 'Raumtemperatur' }, temp(v['temperature.room']));
		point('floorTemperature', { en: 'Floor temperature', de: 'Bodentemperatur' }, temp(v['temperature.floor']));
		point('heating', { en: 'Heating', de: 'Heizt' }, bool(v.heating));
		point(
			'sensorType',
			{ en: 'Regulates by', de: 'Regelt nach' },
			SENSOR_TEXT[/** @type {keyof typeof SENSOR_TEXT} */ (Number(v['settings.sensorType']))] ||
				text(v['settings.sensorType']),
		);
		point('openWindow', { en: 'Open window detection', de: 'Fenster-Erkennung' }, bool(v['settings.openWindow']));
		point('adaptiveMode', { en: 'Adaptive mode', de: 'Adaptiver Modus' }, bool(v['settings.adaptiveMode']));
		point('vacation', { en: 'Vacation', de: 'Urlaub' }, bool(v['vacation.enabled']));
		if (v['vacation.enabled'] === true) {
			sub('vacationBegin', { en: 'Begin', de: 'Beginn' }, day(v['vacation.begin']));
			sub('vacationEnd', { en: 'End', de: 'Ende' }, day(v['vacation.end']));
		}
		point('energy', { en: 'Energy (cloud)', de: 'Energie (Cloud)' }, kwh(v['energy.value0']));
		sub('energyEstimated', { en: 'Estimated today', de: 'Heute geschätzt' }, kwh(v['energy.estimatedToday']));
		sub(
			'loadWatts',
			{ en: 'Heating load', de: 'Heizlast' },
			has(v['energy.loadWatts']) ? `${v['energy.loadWatts']} W` : undefined,
		);
		return { type: 'panel', innerStyle: { maxWidth: 560 }, items };
	}

	/**
	 * Separate page for the weekly schedule: one tab per day with the six
	 * events, filled from apply.scheduleProgram (offered by local control).
	 * The changes are stored there and sent locally at once, so the user
	 * sees whether the thermostat took them.
	 *
	 * @param {string} deviceId device id in `groupId/thermostatId` format
	 * @param {import('@iobroker/dm-utils').ActionContext} context dialog context
	 * @returns {Promise<{refresh: 'none'}>} nothing to reload
	 */
	async _editSchedule(deviceId, context) {
		const none = { refresh: /** @type {const} */ ('none') };
		const ids = this._parseDeviceId(deviceId);
		if (!ids) {
			return none;
		}
		const prefix = this._prefix(ids.groupId, ids.thermostatId);
		const stateId = (d, e, k) => `${prefix}.apply.scheduleProgram.day${d}.event${e}.${k}`;
		/** @type {Record<string, any>} */
		const data = {};
		for (const d of DAYS) {
			for (const e of EVENTS) {
				for (const k of ['time', 'temperature', 'active']) {
					const st = await this.adapter.getStateAsync(stateId(d, e, k));
					if (st && st.val !== null && st.val !== undefined) {
						data[`d${d}e${e}${k}`] = k === 'time' ? String(st.val).slice(0, 5) : st.val;
					}
				}
			}
		}
		if (data.d1e0time === undefined) {
			await context.showMessage({
				en: 'The weekly schedule can only be edited with local control (WD5 connected locally, "Send commands locally" on).',
				de: 'Der Wochenplan lässt sich nur mit lokaler Steuerung bearbeiten (WD5 lokal verbunden, „Befehle lokal senden“ an).',
			});
			return none;
		}

		const result = await context.showForm(this._scheduleSchema(data), {
			data,
			title: { en: 'Weekly schedule', de: 'Wochenplan' },
			maxWidth: 'sm',
		});
		if (!result) {
			return none;
		}
		let changed = 0;
		for (const d of DAYS) {
			for (const e of EVENTS) {
				for (const k of ['time', 'temperature', 'active']) {
					const key = `d${d}e${e}${k}`;
					if (key in result && result[key] !== data[key] && result[key] !== '' && result[key] !== null) {
						await this.adapter.setStateAsync(stateId(d, e, k), { val: result[key], ack: true });
						changed++;
					}
				}
			}
		}
		if (!changed) {
			return none;
		}
		const obj = await this.adapter.getObjectAsync(prefix);
		const serial = obj?.native?.serialNumber ? String(obj.native.serialNumber) : '';
		try {
			const sent =
				!!serial && (await /** @type {any} */ (this.adapter).local?.apply('scheduleProgram', serial, prefix));
			await context.showMessage(
				sent
					? {
							en: 'The thermostat received the schedule. It connects again now so that the adapter can check it (up to 90 s offline); the result is in the log.',
							de: 'Das Thermostat hat den Zeitplan erhalten. Es verbindet sich jetzt neu, damit der Adapter ihn prüfen kann (bis zu 90 s offline); das Ergebnis steht im Log.',
						}
					: {
							en: 'Saved, but not sent: the thermostat is not connected locally or local commands are off.',
							de: 'Gespeichert, aber nicht gesendet: Das Thermostat ist nicht lokal verbunden oder lokale Befehle sind aus.',
						},
			);
		} catch (e) {
			await context.showMessage({
				en: `The schedule was not sent: ${e?.message || e}`,
				de: `Der Zeitplan wurde nicht gesendet: ${e?.message || e}`,
			});
		}
		return none;
	}

	/**
	 * Form of the weekly schedule: a tab per day, a row per event.
	 *
	 * @param {Record<string, any>} data values (keys `d<day>e<event><key>`)
	 * @returns {import('@iobroker/dm-utils').JsonFormSchema} schema
	 */
	_scheduleSchema(data) {
		/** @type {Record<string, any>} */
		const tabs = {};
		for (const d of DAYS) {
			/** @type {Record<string, any>} */
			const items = {};
			for (const e of EVENTS) {
				if (data[`d${d}e${e}time`] === undefined) {
					continue;
				}
				items[`d${d}e${e}time`] = {
					type: 'text',
					label: { en: `Event ${e + 1}: time (HH:MM)`, de: `Schaltpunkt ${e + 1}: Zeit (HH:MM)` },
					validator: `/^([01]?\\d|2[0-3]):[0-5]\\d$/.test(data.d${d}e${e}time)`,
					validatorErrorText: { en: 'HH:MM', de: 'HH:MM' },
					newLine: true,
					xs: 5,
				};
				items[`d${d}e${e}temperature`] = {
					type: 'number',
					label: { en: 'Temperature', de: 'Temperatur' },
					min: 5,
					max: 35,
					step: 0.5,
					unit: '°C',
					xs: 4,
				};
				items[`d${d}e${e}active`] = {
					type: 'checkbox',
					label: { en: 'Active', de: 'Aktiv' },
					xs: 3,
				};
			}
			tabs[`day${d}`] = {
				type: 'panel',
				label: { en: DAY_NAMES.en[d - 1], de: DAY_NAMES.de[d - 1] },
				items,
			};
		}
		return { type: 'tabs', items: tabs };
	}

	/** Builds the object path prefix for a thermostat. */
	_prefix(groupId, thermostatId) {
		return `groups.${safeId(groupId)}.thermostats.${safeId(thermostatId)}`;
	}

	/** Creates a deterministic string id for Device Manager. */
	_toDeviceId(groupId, thermostatId) {
		return `${safeId(groupId)}/${safeId(thermostatId)}`;
	}

	/** Parses group/thermostat ids from native fields or object id fallback. */
	_extractIds(device) {
		let groupId = String(device.native?.groupId ?? '');
		let thermostatId = String(device.native?.thermostatId ?? '');
		if (groupId && thermostatId) {
			return { groupId, thermostatId };
		}

		const parts = String(device._id || '').split('.');
		const groupIndex = parts.indexOf('groups');
		const thermostatIndex = parts.indexOf('thermostats');
		// expected path shape: ...groups.<groupId>.thermostats.<thermostatId>
		if (groupIndex !== -1 && thermostatIndex === groupIndex + GROUP_TO_THERMOSTATS_OFFSET) {
			groupId = groupId || String(parts[groupIndex + 1] || '');
			thermostatId = thermostatId || String(parts[thermostatIndex + 1] || '');
		}

		return { groupId, thermostatId };
	}

	/** Resolves and caches group name by group id. */
	async _getGroupName(groupId, groupNameCache) {
		if (groupNameCache.has(groupId)) {
			return groupNameCache.get(groupId);
		}
		const groupFolderId = `groups.${safeId(groupId)}`;
		const groupObj = await this.adapter.getObjectAsync(groupFolderId);
		const name = String(groupObj?.common?.name || `Group ${groupId}`);
		groupNameCache.set(groupId, name);
		return name;
	}

	/** Parses a deterministic device id string back into groupId and thermostatId. */
	_parseDeviceId(deviceId) {
		const match = String(deviceId ?? '').match(/^([^/]+)\/([^/]+)$/);
		return match ? { groupId: match[1], thermostatId: match[2] } : null;
	}

	/** Writes a control state and returns the latest value from DB. */
	async _writeState(deviceId, suffix, value) {
		const ids = this._parseDeviceId(deviceId);
		if (!ids) {
			throw new Error(`Invalid device id format: ${deviceId}. Expected format: groupId/thermostatId`);
		}
		const { groupId, thermostatId } = ids;
		const base = this._prefix(groupId, thermostatId);
		const id = `${base}.${suffix}`;
		await this.adapter.setStateAsync(id, { val: value, ack: false });
		return (
			(await this.adapter.getStateAsync(id)) || {
				val: value,
				ack: false,
				ts: Date.now(),
				lc: Date.now(),
				from: `system.adapter.${this.adapter.namespace}`,
			}
		);
	}
}

module.exports = { SchlueterDeviceManagement };
