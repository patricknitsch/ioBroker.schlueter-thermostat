// Web component <iob-schlueter-thermostat-card>: one thermostat as a card in the
// look of the small Device Manager card: header with picture, name and status
// icons, the values as small rows and one icon per function, each with its own
// small dialog. The icon of the active mode is green. Bundled by
// scripts/build-webcomponents.mjs into admin/webcomponents/thermostat-card.js;
// its manifest is next to it.
//
// Writes go through the apply concept like every other UI: the values into
// apply.<mode>.*, then apply.<mode>.apply = true. Dialogs and the info read
// their states once when they open, so the card subscribes only what it shows.

import { IobWebComponent, defineWebComponent, getThemeCssVariables } from '@iobroker/web-components/element';
import { svg } from '../lib/icons.js';

const ADAPTER = 'schlueter-thermostat';
const TAG = 'iob-schlueter-thermostat-card';
/** How long an icon shows that its command is being sent */
const BUSY_MS = 2500;
/** WD5: days 1 (Monday) … 7, six events each */
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const EVENTS = [0, 1, 2, 3, 4, 5];
const EVENT_KEYS = ['time', 'temperature', 'active'];
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** States of a thermostat the card shows, relative to the device */
const STATES = [
	'online',
	'heating',
	'thermostatName',
	'connection',
	'temperature.room',
	'temperature.floor',
	'setpoint.active',
	'regulationMode',
	'vacation.enabled',
	'energy.value0',
	'energy.estimatedToday',
];

/** Shown in the editor of a host while no thermostat is chosen */
const SAMPLE = {
	online: true,
	heating: true,
	thermostatName: 'Bathroom',
	connection: 'relay',
	'temperature.room': 21.4,
	'temperature.floor': 24.6,
	'setpoint.active': 23,
	regulationMode: 1,
	'vacation.enabled': false,
	'energy.value0': 3.2,
};

const T = {
	schedule: { en: 'Schedule', de: 'Zeitplan' },
	scheduleMode: { en: 'Schedule mode', de: 'Zeitplan-Modus' },
	comfort: { en: 'Comfort', de: 'Komfort' },
	manual: { en: 'Manual', de: 'Manuell' },
	vacation: { en: 'Vacation', de: 'Urlaub' },
	frost: { en: 'Frost protection', de: 'Frostschutz' },
	boost: { en: 'Boost', de: 'Boost' },
	eco: { en: 'Eco', de: 'Eco' },
	unknown: { en: 'Unknown', de: 'Unbekannt' },
	online: { en: 'Online', de: 'Online' },
	offline: { en: 'Offline', de: 'Offline' },
	cloud: { en: 'Cloud', de: 'Cloud' },
	relay: { en: 'Relay', de: 'Relay' },
	local: { en: 'Local', de: 'Lokal' },
	heating: { en: 'Heating', de: 'Heizt' },
	idle: { en: 'Not heating', de: 'Heizt nicht' },
	room: { en: 'Room', de: 'Raum' },
	floor: { en: 'Floor', de: 'Boden' },
	setpoint: { en: 'Setpoint', de: 'Sollwert' },
	mode: { en: 'Mode', de: 'Modus' },
	energy: { en: 'Energy', de: 'Energie' },
	duration: { en: 'Duration', de: 'Dauer' },
	active: { en: 'Active', de: 'Aktiv' },
	activeSuffix: { en: 'active', de: 'aktiv' },
	begin: { en: 'Begin', de: 'Beginn' },
	end: { en: 'End', de: 'Ende' },
	thermostat: { en: 'Thermostat', de: 'Thermostat' },
	group: { en: 'Group', de: 'Gruppe' },
	serial: { en: 'Serial number', de: 'Seriennummer' },
	serialShort: { en: 'SN', de: 'SN' },
	noThermostat: { en: 'No thermostat found', de: 'Kein Thermostat gefunden' },
	readOnly: { en: 'Thermostat offline – controls disabled', de: 'Thermostat offline – Steuerung gesperrt' },
	moreInfo: { en: 'Thermostat information', de: 'Thermostatinformationen' },
	weekly: { en: 'Weekly schedule', de: 'Wochenplan' },
	rename: { en: 'Rename', de: 'Umbenennen' },
	name: { en: 'Name', de: 'Name' },
	apply: { en: 'Apply', de: 'Anwenden' },
	start: { en: 'Start', de: 'Start' },
	cancel: { en: 'Cancel', de: 'Abbrechen' },
	ok: { en: 'OK', de: 'OK' },
	send: { en: 'Send', de: 'Senden' },
	holdTemperature: { en: 'Hold a temperature', de: 'Temperatur halten' },
	comfortFor: { en: 'Comfort temperature for a time', de: 'Komforttemperatur für eine Zeit' },
	boostFor: { en: 'Full heating (35 °C) for a time', de: 'Volle Heizleistung (35 °C) für eine Zeit' },
	period: { en: 'Period', de: 'Zeitraum' },
	nameOf: { en: 'Name of the thermostat', de: 'Name des Thermostats' },
	confirmSchedule: { en: 'Follow the weekly schedule?', de: 'Dem Wochenplan folgen?' },
	confirmEco: { en: 'Switch to eco (20 °C)?', de: 'Eco-Modus (20 °C) einschalten?' },
	time: { en: 'Time', de: 'Zeit' },
	temperature: { en: 'Temp. °C', de: 'Temp. °C' },
	scheduleReadOnly: {
		en: 'Editing needs local control (WD5, "Send commands locally" on).',
		de: 'Bearbeiten nur mit lokaler Steuerung (WD5, „Befehle lokal senden“ an).',
	},
	noSchedule: { en: 'No schedule known yet', de: 'Noch kein Zeitplan bekannt' },
	invalidTime: { en: 'Invalid time (HH:MM)', de: 'Ungültige Uhrzeit (HH:MM)' },
	dayNames: { en: 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', de: 'Mo,Di,Mi,Do,Fr,Sa,So' },
	general: { en: 'General', de: 'Allgemein' },
	regulation: { en: 'Regulation', de: 'Regelung' },
	regulationMode: { en: 'Regulation mode', de: 'Regelmodus' },
	comfortEnd: { en: 'Comfort until', de: 'Komfort bis' },
	boostEnd: { en: 'Boost until', de: 'Boost bis' },
	connection: { en: 'Connection', de: 'Verbindung' },
	software: { en: 'Software', de: 'Software' },
	roomTemperature: { en: 'Room temperature', de: 'Raumtemperatur' },
	floorTemperature: { en: 'Floor temperature', de: 'Bodentemperatur' },
	energyCloud: { en: 'Energy (cloud)', de: 'Energie (Cloud)' },
	estimatedToday: { en: 'Estimated today', de: 'Heute geschätzt' },
	load: { en: 'Heating load', de: 'Heizlast' },
	noInfo: { en: 'No information yet', de: 'Noch keine Informationen' },
};

/** Regulation modes: number on the thermostat → text and icon */
const MODES = {
	1: { text: T.schedule, icon: 'schedule' },
	2: { text: T.comfort, icon: 'comfort' },
	3: { text: T.manual, icon: 'manual' },
	4: { text: T.vacation, icon: 'flight' },
	6: { text: T.frost, icon: 'frost' },
	8: { text: T.boost, icon: 'rocket' },
	9: { text: T.eco, icon: 'eco' },
};

/**
 * Functions of the card, one icon each, as on the Device Manager card; `mode`: the regulation mode it leads to,
 * whose icon is green while it is active
 *
 * @type {{action: string, icon: Parameters<typeof svg>[0], label: {en: string, de: string}, mode?: number}[]}
 */
const ACTIONS = [
	{ action: 'manual', icon: 'manual', label: T.manual, mode: 3 },
	{ action: 'comfort', icon: 'comfort', label: T.comfort, mode: 2 },
	{ action: 'boost', icon: 'rocket', label: T.boost, mode: 8 },
	{ action: 'schedule', icon: 'schedule', label: T.scheduleMode, mode: 1 },
	{ action: 'eco', icon: 'eco', label: T.eco, mode: 9 },
	{ action: 'vacation', icon: 'flight', label: T.vacation, mode: 4 },
	{ action: 'weekly', icon: 'calendar', label: T.weekly },
	{ action: 'name', icon: 'edit', label: T.rename },
];

/**
 * Rows of the info dialog, read when it opens; `sub`: detail of the row above, small and dimmed
 *
 * @type {{state: string, label: {en: string, de: string}, kind: 'temp' | 'bool' | 'text' | 'time' | 'day' | 'kwh' | 'watt' | 'mode' | 'connection', sub?: boolean, when?: (v: Record<string, unknown>) => boolean}[]}
 */
const INFO_ROWS = [
	{ state: 'thermostatName', label: T.name, kind: 'text' },
	{ state: 'online', label: T.online, kind: 'bool' },
	{ state: 'connection', label: T.connection, kind: 'connection' },
	{ state: 'softwareVersion', label: T.software, kind: 'text' },
	{ state: 'regulationMode', label: T.regulationMode, kind: 'mode' },
	{ state: 'endTime.comfort', label: T.comfortEnd, kind: 'time', sub: true, when: v => num(v.regulationMode) === 2 },
	{ state: 'endTime.boost', label: T.boostEnd, kind: 'time', sub: true, when: v => num(v.regulationMode) === 8 },
	{ state: 'setpoint.active', label: T.setpoint, kind: 'temp' },
	{ state: 'setpoint.manual', label: T.manual, kind: 'temp', sub: true },
	{ state: 'setpoint.comfort', label: T.comfort, kind: 'temp', sub: true },
	{ state: 'setpoint.frostProtection', label: T.frost, kind: 'temp', sub: true },
	{ state: 'temperature.room', label: T.roomTemperature, kind: 'temp' },
	{ state: 'temperature.floor', label: T.floorTemperature, kind: 'temp' },
	{ state: 'heating', label: T.heating, kind: 'bool' },
	{ state: 'vacation.enabled', label: T.vacation, kind: 'bool' },
	{ state: 'vacation.begin', label: T.begin, kind: 'day', sub: true, when: v => v['vacation.enabled'] === true },
	{ state: 'vacation.end', label: T.end, kind: 'day', sub: true, when: v => v['vacation.enabled'] === true },
	{ state: 'energy.value0', label: T.energyCloud, kind: 'kwh' },
	{ state: 'energy.estimatedToday', label: T.estimatedToday, kind: 'kwh', sub: true },
	{ state: 'energy.loadWatts', label: T.load, kind: 'watt', sub: true },
];

const ICON_URL = new URL('../schlueter-thermostat.jpg', import.meta.url).href;

const STYLE = `
:host { display: block; width: 100%; height: 100%; }
* { box-sizing: border-box; }
.card {
	container-type: size;
	width: 100%; height: 100%;
	display: flex; flex-direction: column;
	overflow: hidden;
	background: var(--iob-paper);
	color: var(--iob-text);
	font-family: var(--iob-font-family);
	font-size: var(--iob-font-size);
	border: 1px solid var(--iob-divider);
	border-radius: calc(var(--iob-border-radius) * 2);
}
.header {
	display: flex; align-items: center; gap: 8px;
	padding: 6px 8px 6px 10px;
	background: var(--iob-primary); color: var(--iob-primary-contrast);
}
.header.offline { background: #f44336; color: #fff; }
.header img { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; background: #fff; flex: none; }
.title { flex: 1; min-width: 0; }
.name { font-size: 1em; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.id { font-weight: 400; opacity: .85; }
.sub { font-size: .75em; opacity: .85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.status { display: flex; align-items: center; gap: 4px; flex: none; }
.status .ico { display: inline-flex; align-items: center; padding: 2px; border-radius: 10px; background: rgba(255,255,255,.92); }
.status svg { width: 14px; height: 14px; }
.info-btn {
	width: 26px; height: 26px; padding: 3px; flex: none; border: 0; border-radius: 50%;
	background: transparent; color: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
}
.info-btn:hover { background: rgba(255,255,255,.2); }
.info-btn svg { width: 20px; height: 20px; }
.values {
	flex: 1; min-height: 0; overflow: auto; padding: 6px 10px;
	display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 0 12px; align-content: start;
}
.value { display: flex; justify-content: space-between; gap: 6px; padding: 2px 0; font-size: 12px; opacity: .7; white-space: nowrap; }
.value .label { overflow: hidden; text-overflow: ellipsis; }
.actions { display: flex; flex-wrap: wrap; gap: 2px; padding: 2px 6px; border-top: 1px solid var(--iob-divider); }
.action {
	width: 34px; height: 34px; padding: 6px; border: 0; border-radius: 50%;
	background: transparent; cursor: pointer;
	display: inline-flex; align-items: center; justify-content: center;
}
.action:hover { background: var(--iob-divider); }
.action.active { background: rgba(76,175,80,.18); }
.action svg { width: 22px; height: 22px; }
.action.busy { animation: pulse 1s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .5; } }
button:disabled { cursor: default; opacity: .4; }
.empty { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--iob-text-secondary); padding: 12px; text-align: center; }
.edit button { pointer-events: none; }
`;

/** Styles of the info dialog: its element is moved into the dialog of the host, outside the card */
const INFO_STYLE = `
:host { display: block; color: var(--iob-text); font-family: var(--iob-font-family); font-size: var(--iob-font-size); }
.blocks { columns: 2 220px; column-gap: 24px; }
.block { break-inside: avoid; }
.row { padding: 2px 0; font-size: .9em; word-break: break-word; }
.row b { font-weight: 600; }
.row.sub { padding-left: 12px; font-size: .8em; opacity: .7; }
.empty { color: var(--iob-text-secondary); }
`;

/** Styles of the dialogs of the functions: a coloured bar per part, fields in a grid, buttons at the bottom */
const DIALOG_STYLE = `
:host { display: block; color: var(--iob-text); font-family: var(--iob-font-family); font-size: var(--iob-font-size); }
* { box-sizing: border-box; }
.bar {
	margin: 10px 0 6px; padding: 4px 10px; border-radius: var(--iob-border-radius);
	background: var(--iob-primary); color: var(--iob-primary-contrast);
	font-size: .8em; font-weight: 600; text-transform: uppercase; letter-spacing: .04em;
}
.bar:first-child { margin-top: 0; }
.grid { display: grid; gap: 6px 10px; align-items: end; }
.text { font-size: .9em; }
.hint { font-size: .85em; color: var(--iob-warning); margin-top: 8px; }
.error { font-size: .85em; color: var(--iob-error, #f44336); margin-top: 8px; }
label { display: flex; flex-direction: column; gap: 2px; font-size: .75em; color: var(--iob-text-secondary); min-width: 0; }
label.check { flex-direction: row; align-items: center; gap: 4px; font-size: .85em; color: var(--iob-text); white-space: nowrap; }
.field { display: flex; align-items: center; gap: 4px; }
.field span { font-size: 1.1em; }
input:not([type=checkbox]) {
	width: 100%; min-width: 0; padding: 5px 6px; font: inherit; font-size: 1.15em;
	color: var(--iob-text); background: transparent;
	border: 1px solid var(--iob-divider); border-radius: var(--iob-border-radius);
}
input[type=checkbox] { margin: 0; width: 18px; height: 18px; accent-color: var(--iob-primary); }
input.changed { border-color: var(--iob-warning); }
input:disabled { opacity: .6; }
.days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.day {
	padding: 5px 0; border: 1px solid var(--iob-divider); border-radius: var(--iob-border-radius);
	background: transparent; color: var(--iob-text); font: inherit; font-size: .85em; text-transform: none; cursor: pointer;
}
.day.on { background: var(--iob-primary); color: var(--iob-primary-contrast); border-color: var(--iob-primary); }
.day.dirty { border-color: var(--iob-warning); }
.events { display: grid; grid-template-columns: 1fr 1fr auto; gap: 6px 8px; align-items: center; margin-top: 8px; }
.events .h { font-size: .75em; color: var(--iob-text-secondary); }
.buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.buttons button {
	padding: 6px 14px; font-family: inherit; font-size: .85em; font-weight: 600; text-transform: uppercase;
	border: 0; border-radius: var(--iob-border-radius); background: transparent; color: var(--iob-primary); cursor: pointer;
}
.buttons button.primary { background: var(--iob-primary); color: var(--iob-primary-contrast); }
`;

/**
 * @typedef {{type: 'number' | 'checkbox' | 'text' | 'date', name: string, label?: {en: string, de: string}, value: unknown, unit?: string, min?: number, max?: number, step?: number}} DialogField
 * @typedef {{bar?: {en: string, de: string}, text?: {en: string, de: string}, cols?: number, fields?: DialogField[]}} DialogPart
 */

/**
 * @param {unknown} value text
 * @returns {string} HTML-escaped text
 */
function esc(value) {
	return String(value ?? '').replace(
		/[&<>"']/g,
		c =>
			/** @type {Record<string, string>} */ ({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				'"': '&quot;',
				"'": '&#39;',
			})[c],
	);
}

/**
 * @param {unknown} value number or anything
 * @returns {number | null} finite number or null
 */
function num(value) {
	const n = typeof value === 'number' ? value : value === null || value === '' ? NaN : Number(value);
	return Number.isFinite(n) ? n : null;
}

/**
 * @param {unknown} value number of the dialog
 * @param {number} min minimum
 * @param {number} max maximum
 * @param {number} step step
 * @returns {number | null} within the limits and on the step, null if no number
 */
function clamp(value, min, max, step) {
	const n = num(value);
	return n === null ? null : Math.min(max, Math.max(min, Math.round(n / step) * step));
}

/**
 * @param {string} base full id of a thermostat device
 * @returns {{groupId: string, thermostatId: string}} numbers of group and thermostat from the object id
 */
function idsOf(base) {
	const m = base.match(/\.groups\.([^.]+)\.thermostats\.([^.]+)$/);
	return { groupId: m?.[1] || '', thermostatId: m?.[2] || '' };
}

/**
 * @param {string} base full id of a thermostat device
 * @returns {string} id of its group folder
 */
function groupOf(base) {
	return base.replace(/\.thermostats\.[^.]+$/, '');
}

class ThermostatCard extends IobWebComponent {
	/** @type {string} thermostat found without a setting: the first of the instance */
	#autoBase = '';

	/** @type {string} instance the automatic search ran for */
	#searched = '';

	/** @type {string} function being sent */
	#busy = '';

	/** @type {ReturnType<typeof setTimeout> | undefined} */
	#busyTimer;

	constructor() {
		super();
		const root = this.attachShadow({ mode: 'open' });
		root.innerHTML = `<style>${STYLE}</style><div class="card"></div>`;
		root.addEventListener('click', e => this.#onClick(/** @type {Event} */ (e)));
	}

	disconnectedCallback() {
		super.disconnectedCallback();
		clearTimeout(this.#busyTimer);
		this.#busy = '';
	}

	/** @returns {string} instance of the settings, `schlueter-thermostat.0` if none */
	get #instance() {
		const instance = String(this.settings.instance || '').replace(/^system\.adapter\./, '');
		return instance || `${ADAPTER}.0`;
	}

	/** @returns {string} full id of the thermostat device, empty while unknown */
	get #base() {
		return String(this.settings.thermostat || '') || this.#autoBase;
	}

	/**
	 * @param {Record<string, unknown>} settings settings of the host
	 * @returns {string[]} states of the thermostat the card shows
	 */
	getStateIds(settings) {
		const base = String(settings.thermostat || '') || this.#autoBase;
		return base ? STATES.map(s => `${base}.${s}`) : [];
	}

	/**
	 * @param {Record<string, unknown>} settings settings of the host
	 * @returns {string[]} the device and its group, for their names
	 */
	getObjectIds(settings) {
		const base = String(settings.thermostat || '') || this.#autoBase;
		return base ? [base, groupOf(base)] : [];
	}

	/** Without a chosen thermostat, take the first one of the instance */
	#findThermostat() {
		const instance = this.#instance;
		if (!this.socket || this.settings.thermostat || this.#searched === instance) {
			return;
		}
		this.#searched = instance;
		this.socket
			.getObjectViewSystem('device', `${instance}.groups.`, `${instance}.groups.香`)
			.then(devices => {
				const ids = Object.keys(devices || {})
					.filter(id => /\.thermostats\.[^.]+$/.test(id))
					.sort();
				if (ids[0] && this.#instance === instance) {
					this.#autoBase = ids[0];
					// the setter subscribes the states of the new thermostat
					this.settings = { ...this.settings };
				}
			})
			.catch(() => {});
	}

	/**
	 * @param {string} state state id relative to the thermostat
	 * @returns {unknown} its value; sample data in the editor
	 */
	#val(state) {
		const base = this.#base;
		if (!base) {
			return /** @type {Record<string, unknown>} */ (SAMPLE)[state];
		}
		return this.states[`${base}.${state}`]?.val;
	}

	/**
	 * @param {string[]} states state ids relative to the thermostat
	 * @returns {Promise<Record<string, unknown>>} their values, read once
	 */
	async #read(states) {
		const base = this.#base;
		const socket = this.socket;
		if (!base || !socket) {
			return {};
		}
		const values = await Promise.all(states.map(s => socket.getState(`${base}.${s}`).catch(() => null)));
		return Object.fromEntries(states.map((s, i) => [s, values[i]?.val]));
	}

	/**
	 * @param {unknown} value temperature
	 * @returns {string} formatted with one decimal, `–` if unknown
	 */
	#temp(value) {
		const n = num(value);
		if (n === null) {
			return '–';
		}
		return n.toLocaleString(this.systemLang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
	}

	/** @returns {boolean} the thermostat takes commands (adapter blocks them while offline in the cloud) */
	#writable() {
		if (this.editMode || !this.socket || !this.#base) {
			return false;
		}
		const connection = this.#val('connection');
		return this.#val('online') !== false || connection === 'relay' || connection === 'local';
	}

	/** @returns {number | null} energy of today: the local estimate in local-only mode, else the cloud value */
	#energy() {
		const connection = String(this.#val('connection') || 'cloud');
		return num(
			connection === 'local' && num(this.#val('energy.estimatedToday')) !== null
				? this.#val('energy.estimatedToday')
				: this.#val('energy.value0'),
		);
	}

	/** Draws the card: header, the values as small rows and the icons of the functions */
	render() {
		const card = /** @type {HTMLElement} */ (this.shadowRoot?.querySelector('.card'));
		this.#findThermostat();
		const base = this.#base;
		// no thermostat and not in the editor: say so instead of showing made-up values
		if (!base && this.socket && !this.editMode) {
			card.className = 'card';
			card.innerHTML = `<div class="empty">${esc(this.text(T.noThermostat))}</div>`;
			return;
		}
		const online = this.#val('online') !== false;
		const deviceName = this.text(/** @type {any} */ (this.objects[base]?.common?.name));
		const name = String(this.#val('thermostatName') || deviceName || 'Thermostat');
		const group = base ? this.text(/** @type {any} */ (this.objects[groupOf(base)]?.common?.name)) : 'Ground floor';
		// the numbers of the cloud as the device object has them; the object id only as fallback
		const native = /** @type {Record<string, unknown>} */ (this.objects[base]?.native || {});
		const ids = base ? idsOf(base) : { groupId: '101254', thermostatId: '258188' };
		const thermostatId = String(native.thermostatId ?? ids.thermostatId);
		const groupId = String(native.groupId ?? ids.groupId);
		const serial = native.serialNumber ? String(native.serialNumber) : base ? '' : '1013W220';
		const tooltip = [
			`${this.text(T.thermostat)}: ${thermostatId}`,
			`${this.text(T.group)}: ${groupId}`,
			serial ? `${this.text(T.serial)}: ${serial}` : '',
		]
			.filter(Boolean)
			.join('\n');

		card.className = `card${this.editMode ? ' edit' : ''}`;
		card.innerHTML = `
			<div class="header${online ? '' : ' offline'}">
				<img src="${ICON_URL}" alt="">
				<div class="title">
					<div class="name" title="${esc(`${name}\n${tooltip}`)}">${esc(name)}${thermostatId ? ` <span class="id">(${esc(thermostatId)})</span>` : ''}</div>
					<div class="sub" title="${esc(tooltip)}">${esc(group || this.text(T.group))}${groupId ? ` (${esc(groupId)})` : ''}${serial ? ` · ${esc(this.text(T.serialShort))} ${esc(serial)}` : ''}</div>
				</div>
				<div class="status">${this.#statusIcons(online)}</div>
				<button class="info-btn" data-info="1" title="${esc(this.text(T.moreInfo))}">${this.#infoIcon()}</button>
			</div>
			<div class="values">${this.#values()}</div>
			${this.#actions()}`;
	}

	/** @returns {string} SVG of the info button (the Material "info" icon) */
	#infoIcon() {
		return '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>';
	}

	/**
	 * Status icons as on the Device Manager card: connection, heating, vacation
	 *
	 * @param {boolean} online thermostat online
	 * @returns {string} HTML
	 */
	#statusIcons(online) {
		const connection = String(this.#val('connection') || 'cloud');
		const connIcon = connection === 'local' ? 'home' : connection === 'relay' ? 'relay' : 'cloud';
		const connText = this.text(T[/** @type {'cloud'} */ (connection)] || T.cloud);
		const heating = this.#val('heating') === true;
		const icons = [
			`<span class="ico" title="${esc(`${this.text(online ? T.online : T.offline)} – ${connText}`)}">${svg(connIcon, online ? (connection === 'cloud' ? 'info' : 'ok') : 'error')}</span>`,
			`<span class="ico" title="${esc(this.text(heating ? T.heating : T.idle))}">${svg('fire', heating ? 'warning' : 'inactive')}</span>`,
		];
		if (this.#val('vacation.enabled') === true) {
			icons.push(`<span class="ico" title="${esc(this.text(T.vacation))}">${svg('flight', 'info')}</span>`);
		}
		return icons.join('');
	}

	/** @returns {string} the values of the card: small, dimmed rows */
	#values() {
		const mode = num(this.#val('regulationMode'));
		const modeInfo = mode !== null ? MODES[/** @type {keyof typeof MODES} */ (mode)] : undefined;
		const energy = this.#energy();
		const rows = [
			[T.room, `${this.#temp(this.#val('temperature.room'))} °C`],
			[T.floor, `${this.#temp(this.#val('temperature.floor'))} °C`],
			[T.setpoint, `${this.#temp(this.#val('setpoint.active'))} °C`],
			[T.mode, this.text(modeInfo?.text || T.unknown)],
		];
		if (energy !== null) {
			rows.push([T.energy, `${energy.toLocaleString(this.systemLang, { maximumFractionDigits: 2 })} kWh`]);
		}
		return rows
			.map(
				([label, value]) =>
					`<div class="value"><span class="label">${esc(this.text(/** @type {{en: string, de: string}} */ (label)))}</span><span>${esc(value)}</span></div>`,
			)
			.join('');
	}

	/** @returns {string} one icon per function; the icon of the active mode is green */
	#actions() {
		const writable = this.#writable();
		const offline = !writable && this.#base && !this.editMode && this.socket;
		const mode = num(this.#val('regulationMode'));
		return `<div class="actions">${ACTIONS.map(a => {
			const active = a.mode !== undefined && a.mode === mode;
			const label = active ? `${this.text(a.label)} (${this.text(T.activeSuffix)})` : this.text(a.label);
			const title = offline ? `${label} – ${this.text(T.readOnly)}` : label;
			return `<button class="action${active ? ' active' : ''}${this.#busy === a.action ? ' busy' : ''}" data-action="${a.action}" title="${esc(title)}" ${writable || this.editMode ? '' : 'disabled'}>${svg(a.icon, active ? 'ok' : 'info')}</button>`;
		}).join('')}</div>`;
	}

	/** @param {Event} e click somewhere in the card */
	#onClick(e) {
		if (this.editMode) {
			return;
		}
		const target = /** @type {HTMLElement} */ (e.target).closest('button');
		if (!target || target.hasAttribute('disabled')) {
			return;
		}
		if (target.dataset.info) {
			// read-only: also while the thermostat is offline
			this.#showInfo().catch(err => console.warn(`<${TAG}>: ${err}`));
			return;
		}
		if (target.dataset.action && this.#writable()) {
			this.#onAction(target.dataset.action).catch(err => console.warn(`<${TAG}>: ${err}`));
		}
	}

	/**
	 * @param {unknown} value value of a state
	 * @param {string} kind how it is shown
	 * @returns {string} formatted value, empty if the thermostat has none
	 */
	#infoValue(value, kind) {
		if (value === null || value === undefined || value === '') {
			return '';
		}
		const n = num(value);
		switch (kind) {
			case 'bool':
				return value === true || value === 'true' ? '✓' : '✗';
			case 'temp':
				return n === null ? '' : `${this.#temp(n)} °C`;
			case 'kwh':
				return n === null ? '' : `${n.toLocaleString(this.systemLang, { maximumFractionDigits: 2 })} kWh`;
			case 'watt':
				return n === null ? '' : `${n} W`;
			case 'time':
				return String(value).replace('T', ' ').slice(0, 16);
			case 'day':
				return String(value).slice(0, 10);
			case 'mode':
				return this.text(MODES[/** @type {keyof typeof MODES} */ (n ?? 0)]?.text || T.unknown);
			case 'connection':
				return this.text(T[/** @type {'cloud'} */ (String(value))] || String(value));
			default:
				return String(value);
		}
	}

	/** Info dialog as the Device Manager details: points bold, their details small and dimmed */
	async #showInfo() {
		const base = this.#base;
		if (!base || !this.socket) {
			return;
		}
		const values = await this.#read(INFO_ROWS.map(r => r.state));
		const native = /** @type {Record<string, unknown>} */ (this.objects[base]?.native || {});
		const ids = idsOf(base);
		/** @type {{label: {en: string, de: string}, value: string, sub?: boolean}[]} */
		const rows = [
			{ label: T.thermostat, value: String(native.thermostatId ?? ids.thermostatId) },
			{ label: T.serial, value: native.serialNumber ? String(native.serialNumber) : '' },
			...INFO_ROWS.filter(r => !r.when || r.when(values)).map(r => ({
				label: r.label,
				value: this.#infoValue(values[r.state], r.kind),
				sub: r.sub,
			})),
		].filter(r => r.value !== '');
		// a point and its details stay together in one block; the blocks fill the width of the dialog
		/** @type {string[]} */
		const blocks = [];
		for (const r of rows) {
			const row = r.sub
				? `<div class="row sub">${esc(this.text(r.label))}: ${esc(r.value)}</div>`
				: `<div class="row"><b>${esc(this.text(r.label))}:</b> ${esc(r.value)}</div>`;
			if (r.sub && blocks.length) {
				blocks[blocks.length - 1] += row;
			} else {
				blocks.push(row);
			}
		}
		const html = blocks.map(b => `<div class="block">${b}</div>`).join('');
		const element = this.#themed();
		element.attachShadow({
			mode: 'open',
		}).innerHTML = `<style>${INFO_STYLE}</style>${html ? `<div class="blocks">${html}</div>` : `<div class="empty">${esc(this.text(T.noInfo))}</div>`}`;
		const name = String(
			this.#val('thermostatName') ||
				this.text(/** @type {any} */ (this.objects[base]?.common?.name)) ||
				ids.thermostatId,
		);
		await this.openDialog({ title: name, element, width: 560 });
	}

	/** @returns {HTMLElement} element of a dialog that takes the theme along: it leaves the card */
	#themed() {
		const element = document.createElement('div');
		for (const [name, value] of Object.entries(getThemeCssVariables(this.theme))) {
			element.style.setProperty(name, value);
		}
		return element;
	}

	/**
	 * Dialog of a function in the look of the Device Manager dialogs: a coloured bar per part, small fields,
	 * the button of the function at the bottom. Rendered by the card itself, so it looks the same in every host.
	 *
	 * @param {{en: string, de: string}} title title of the dialog
	 * @param {DialogPart[]} parts parts of the dialog, each below its bar
	 * @param {{en: string, de: string}} ok text of the button of the function
	 * @returns {Promise<Record<string, string | number | boolean> | null>} the values of the fields, null if cancelled
	 */
	async #dialog(title, parts, ok) {
		const element = this.#themed();
		const html = parts
			.map(part => {
				const fields = (part.fields || []).map(f => this.#field(f)).join('');
				return `${part.bar ? `<div class="bar">${esc(this.text(part.bar))}</div>` : ''}${
					part.text ? `<div class="text">${esc(this.text(part.text))}</div>` : ''
				}${fields ? `<div class="grid" style="grid-template-columns: repeat(${part.cols || 1}, minmax(0, 1fr))">${fields}</div>` : ''}`;
			})
			.join('');
		const root = element.attachShadow({ mode: 'open' });
		root.innerHTML = `<style>${DIALOG_STYLE}</style><form>${html}<div class="buttons"><button type="button" data-close="1">${esc(this.text(T.cancel))}</button><button type="submit" class="primary">${esc(this.text(ok))}</button></div></form>`;
		const form = /** @type {HTMLFormElement} */ (root.querySelector('form'));
		const close = (/** @type {unknown} */ detail) =>
			element.dispatchEvent(new CustomEvent('iob-dialog-close', { detail, bubbles: true, composed: true }));
		form.addEventListener('submit', e => {
			e.preventDefault();
			/** @type {Record<string, string | number | boolean>} */
			const values = {};
			for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll('input'))) {
				if (input.type === 'checkbox') {
					values[input.name] = input.checked;
				} else if (input.type === 'number') {
					if (num(input.value) !== null) {
						values[input.name] = Number(input.value);
					}
				} else {
					values[input.name] = input.value.trim();
				}
			}
			close(values);
		});
		root.querySelector('[data-close]')?.addEventListener('click', () => close(null));
		const result = await this.openDialog({ title, element, width: 360 });
		return result && typeof result === 'object'
			? /** @type {Record<string, string | number | boolean>} */ (result)
			: null;
	}

	/**
	 * @param {DialogField} f field of a dialog
	 * @returns {string} HTML
	 */
	#field(f) {
		const name = esc(f.name);
		if (f.type === 'checkbox') {
			return `<label class="check"><input type="checkbox" name="${name}" ${f.value === true ? 'checked' : ''}>${esc(this.text(f.label))}</label>`;
		}
		const limits = f.type === 'number' ? ` min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}"` : '';
		return `<label>${esc(this.text(f.label))}<span class="field"><input type="${f.type}" name="${name}" value="${esc(f.value ?? '')}"${limits}>${f.unit ? `<span>${esc(f.unit)}</span>` : ''}</span></label>`;
	}

	/**
	 * @param {{en: string, de: string}} title title of the dialog
	 * @param {{en: string, de: string}} text question
	 * @param {{en: string, de: string}} ok text of the button
	 * @returns {Promise<boolean>} confirmed
	 */
	async #confirm(title, text, ok) {
		return !!(await this.#dialog(title, [{ text }], ok));
	}

	/**
	 * An icon of the functions: its dialog, then the apply states
	 *
	 * @param {string} action data-action of the icon
	 */
	async #onAction(action) {
		const temp = { type: /** @type {const} */ ('number'), min: 5, max: 35, step: 0.5, unit: '°C' };
		const minutes = { type: /** @type {const} */ ('number'), min: 1, max: 1440, step: 1, unit: 'min' };
		switch (action) {
			case 'manual': {
				const v = await this.#read(['apply.manual.setpoint', 'setpoint.manual']);
				const result = await this.#dialog(
					T.manual,
					[
						{
							bar: T.holdTemperature,
							fields: [
								{
									...temp,
									name: 'setpoint',
									label: T.setpoint,
									value: num(v['apply.manual.setpoint']) ?? num(v['setpoint.manual']) ?? 21,
								},
							],
						},
					],
					T.apply,
				);
				const setpoint = clamp(result?.setpoint, 5, 35, 0.5);
				return result && this.#apply(action, setpoint !== null ? { setpoint } : {});
			}
			case 'comfort': {
				const v = await this.#read([
					'apply.comfort.setpoint',
					'setpoint.comfort',
					'apply.comfort.durationMinutes',
				]);
				const result = await this.#dialog(
					T.comfort,
					[
						{
							bar: T.comfortFor,
							cols: 2,
							fields: [
								{
									...temp,
									min: 12,
									name: 'setpoint',
									label: T.setpoint,
									value: num(v['apply.comfort.setpoint']) ?? num(v['setpoint.comfort']) ?? 22,
								},
								{
									...minutes,
									name: 'durationMinutes',
									label: T.duration,
									value: num(v['apply.comfort.durationMinutes']) ?? 180,
								},
							],
						},
					],
					T.start,
				);
				if (!result) {
					return;
				}
				const setpoint = clamp(result.setpoint, 12, 35, 0.5);
				const durationMinutes = clamp(result.durationMinutes, 1, 1440, 1);
				return this.#apply(action, {
					...(setpoint !== null ? { setpoint } : {}),
					...(durationMinutes !== null ? { durationMinutes } : {}),
				});
			}
			case 'boost': {
				const v = await this.#read(['apply.boost.durationMinutes']);
				const result = await this.#dialog(
					T.boost,
					[
						{
							bar: T.boostFor,
							fields: [
								{
									...minutes,
									name: 'durationMinutes',
									label: T.duration,
									value: num(v['apply.boost.durationMinutes']) ?? 60,
								},
							],
						},
					],
					T.start,
				);
				const durationMinutes = clamp(result?.durationMinutes, 1, 1440, 1);
				return result && this.#apply(action, durationMinutes !== null ? { durationMinutes } : {});
			}
			case 'schedule':
				return (await this.#confirm(T.scheduleMode, T.confirmSchedule, T.apply)) && this.#apply(action, {});
			case 'eco':
				return (await this.#confirm(T.eco, T.confirmEco, T.apply)) && this.#apply(action, {});
			case 'vacation': {
				const keys = ['enabled', 'begin', 'end'];
				const v = await this.#read(keys.flatMap(k => [`apply.vacation.${k}`, `vacation.${k}`]));
				const pick = (/** @type {string} */ k) => v[`apply.vacation.${k}`] ?? v[`vacation.${k}`];
				const result = await this.#dialog(
					T.vacation,
					[
						{
							bar: T.vacation,
							fields: [
								{ type: 'checkbox', name: 'enabled', label: T.active, value: pick('enabled') === true },
							],
						},
						{
							bar: T.period,
							cols: 2,
							fields: [
								{
									type: 'date',
									name: 'begin',
									label: T.begin,
									value: String(pick('begin') || '').slice(0, 10),
								},
								{
									type: 'date',
									name: 'end',
									label: T.end,
									value: String(pick('end') || '').slice(0, 10),
								},
							],
						},
					],
					T.apply,
				);
				if (!result) {
					return;
				}
				/** @type {Record<string, ioBroker.StateValue>} */
				const values = { enabled: result.enabled === true };
				for (const k of ['begin', 'end']) {
					if (DAY_RE.test(String(result[k] || ''))) {
						values[k] = String(result[k]);
					}
				}
				return this.#apply(action, values);
			}
			case 'name': {
				const v = await this.#read(['apply.name.value', 'thermostatName']);
				const current = String(v['apply.name.value'] || v.thermostatName || '');
				const result = await this.#dialog(
					T.rename,
					[{ bar: T.nameOf, fields: [{ type: 'text', name: 'value', label: T.name, value: current }] }],
					T.rename,
				);
				const value = String(result?.value ?? '').trim();
				return result && value && value !== current && this.#apply(action, { value });
			}
			case 'weekly':
				return this.#editSchedule();
		}
	}

	/**
	 * Weekly schedule: a button per day and the six events of the chosen day. Read once when the dialog opens;
	 * the changed events are stored in apply.scheduleProgram and its apply button is pressed.
	 */
	async #editSchedule() {
		const keys = DAYS.flatMap(d =>
			EVENTS.flatMap(e =>
				EVENT_KEYS.flatMap(k => [
					`apply.scheduleProgram.day${d}.event${e}.${k}`,
					`schedule.day${d}.event${e}.${k}`,
				]),
			),
		);
		const v = await this.#read(keys);
		const editable = v['apply.scheduleProgram.day1.event0.time'] != null && this.#writable();
		/** @type {(d: number, e: number, k: string) => unknown} */
		const stored = (d, e, k) => {
			const value = v[`apply.scheduleProgram.day${d}.event${e}.${k}`] ?? v[`schedule.day${d}.event${e}.${k}`];
			return k === 'time' && typeof value === 'string' ? value.slice(0, 5) : value;
		};
		/** @type {Map<string, string | number | boolean>} edits, `day.event.key` → value */
		const draft = new Map();
		const value = (/** @type {number} */ d, /** @type {number} */ e, /** @type {string} */ k) =>
			draft.has(`${d}.${e}.${k}`) ? draft.get(`${d}.${e}.${k}`) : stored(d, e, k);
		let day = 1;
		const names = this.text(T.dayNames).split(',');
		const element = this.#themed();
		const root = element.attachShadow({ mode: 'open' });
		const close = (/** @type {unknown} */ detail) =>
			element.dispatchEvent(new CustomEvent('iob-dialog-close', { detail, bubbles: true, composed: true }));
		const draw = (/** @type {string} */ error = '') => {
			const days = DAYS.map(
				d =>
					`<button type="button" class="day${d === day ? ' on' : ''}${[...draft.keys()].some(k => k.startsWith(`${d}.`)) ? ' dirty' : ''}" data-day="${d}">${esc(names[d - 1])}</button>`,
			).join('');
			const dis = editable ? '' : 'disabled';
			const changed = (/** @type {number} */ e, /** @type {string} */ k) =>
				draft.has(`${day}.${e}.${k}`) ? ' class="changed"' : '';
			const events =
				value(day, 0, 'time') == null
					? `<div class="text">${esc(this.text(T.noSchedule))}</div>`
					: `<div class="events"><span class="h">${esc(this.text(T.time))}</span><span class="h">${esc(this.text(T.temperature))}</span><span class="h">${esc(this.text(T.active))}</span>${EVENTS.map(
							e => `
						<input type="time"${changed(e, 'time')} data-k="${day}.${e}.time" value="${esc(value(day, e, 'time') ?? '')}" ${dis}>
						<input type="number"${changed(e, 'temperature')} data-k="${day}.${e}.temperature" min="5" max="35" step="0.5" value="${num(value(day, e, 'temperature')) ?? ''}" ${dis}>
						<input type="checkbox"${changed(e, 'active')} data-k="${day}.${e}.active" ${value(day, e, 'active') === true ? 'checked' : ''} ${dis}>`,
						).join('')}</div>`;
			root.innerHTML = `<style>${DIALOG_STYLE}</style>
				<div class="bar">${esc(this.text(T.weekly))}</div>
				<div class="days">${days}</div>
				${events}
				${editable ? '' : `<div class="hint">${esc(this.text(T.scheduleReadOnly))}</div>`}
				${error ? `<div class="error">${esc(error)}</div>` : ''}
				<div class="buttons">${
					editable
						? `<button type="button" data-close="1">${esc(this.text(T.cancel))}</button><button type="button" class="primary" data-send="1">${esc(this.text(T.send))}</button>`
						: `<button type="button" class="primary" data-close="1">${esc(this.text(T.ok))}</button>`
				}</div>`;
		};
		root.addEventListener('input', e => {
			const input = /** @type {HTMLInputElement} */ (e.target);
			const key = input.dataset?.k;
			if (!key) {
				return;
			}
			const [d, ev, k] = key.split('.');
			const val = k === 'active' ? input.checked : k === 'temperature' ? num(input.value) : input.value;
			if (val === null || val === '') {
				return;
			}
			if (val === stored(Number(d), Number(ev), k)) {
				draft.delete(key);
			} else {
				draft.set(key, val);
			}
			input.classList.toggle('changed', draft.has(key));
		});
		root.addEventListener('change', e => root.dispatchEvent(new Event('input', e)));
		root.addEventListener('click', e => {
			const button = /** @type {HTMLElement} */ (e.target).closest('button');
			if (!button) {
				return;
			}
			if (button.dataset.day) {
				day = Number(button.dataset.day);
				draw();
			} else if (button.dataset.close) {
				close(null);
			} else if (button.dataset.send) {
				const bad = [...draft].find(([k, val]) => k.endsWith('.time') && !TIME_RE.test(String(val)));
				if (bad) {
					draw(`${this.text(T.invalidTime)}: ${bad[1]}`);
					return;
				}
				close(
					Object.fromEntries(
						[...draft].map(([k, val]) => {
							const [d, ev, f] = k.split('.');
							return [`day${d}.event${ev}.${f}`, val];
						}),
					),
				);
			}
		});
		draw();
		const result = await this.openDialog({ title: T.weekly, element, width: 380 });
		if (result && typeof result === 'object' && Object.keys(result).length) {
			await this.#apply('scheduleProgram', /** @type {Record<string, ioBroker.StateValue>} */ (result));
		}
	}

	/**
	 * Store the values of a mode and press its apply button
	 *
	 * @param {string} apply apply folder
	 * @param {Record<string, ioBroker.StateValue>} values states of the folder
	 */
	async #apply(apply, values) {
		const base = this.#base;
		if (!base || !this.#writable()) {
			return;
		}
		const busy = apply === 'scheduleProgram' ? 'weekly' : apply;
		this.#busy = busy;
		clearTimeout(this.#busyTimer);
		this.#busyTimer = setTimeout(() => {
			this.#busy = '';
			this.render();
		}, BUSY_MS);
		this.render();
		for (const [key, val] of Object.entries(values)) {
			await this.setState(`${base}.apply.${apply}.${key}`, val);
		}
		await this.setState(`${base}.apply.${apply}.apply`, true);
	}
}

defineWebComponent(TAG, ThermostatCard);

export { ThermostatCard };
