'use strict';

// ============================================================================
// Functions of the Device Manager cards: one icon per function, each with its
// own small dialog or confirmation. They go through the apply concept like
// every other UI: the values of a mode are stored in apply.<mode>.* with
// ack true, then apply.<mode>.apply is pressed with ack false.
// ============================================================================

const { icon } = require('./dm-indicators');

/**
 * @typedef {import('@iobroker/dm-utils').ActionContext} ActionContext
 * @typedef {import('@iobroker/dm-utils').JsonFormSchema['items'][string]} DialogItem item of a dialog
 * @typedef {NonNullable<Parameters<ActionContext['showForm']>[1]>['buttons']} DialogButtons buttons of a dialog
 * @typedef {{mode?: number, refresh?: string}} ActionResult regulation mode the thermostat changes to, or what to reload
 */

const NONE = { refresh: 'none' };
/** The cards are reloaded, e.g. for the colour of the active mode */
const RELOAD = { refresh: 'devices' };
/** How long a mode function waits for the new regulation mode before it reloads the cards */
const MODE_WAIT_MS = 15000;
const MODE_POLL_MS = 1000;
/** Regulation mode each apply folder leads to */
const MODE_OF = { schedule: 1, comfort: 2, manual: 3, vacation: 4, frostProtection: 6, boost: 8, eco: 9 };
/** Function of each regulation mode, whose icon shows the active mode */
const ACTION_OF_MODE = {
	1: 'followSchedule',
	2: 'comfort',
	3: 'manual',
	4: 'vacation',
	6: 'frostProtection',
	8: 'boost',
	9: 'eco',
};

/**
 * Coloured bar above a part of a dialog.
 *
 * @param {ioBroker.StringOrTranslated} text bar text
 * @returns {DialogItem} header item
 */
function bar(text) {
	return { type: 'header', text, size: 6, newLine: true, xs: 12, sm: 12 };
}

/**
 * Apply button of a dialog with its own text.
 *
 * @param {ioBroker.StringOrTranslated} label button text
 * @returns {DialogButtons} buttons of the dialog
 */
function buttons(label) {
	return [{ type: 'apply', label, variant: 'contained', color: 'primary' }, 'cancel'];
}

/**
 * A number within limits, rounded to the step, or the fallback.
 *
 * @param {unknown} val value of the dialog
 * @param {number} min minimum
 * @param {number} max maximum
 * @param {number} step step
 * @param {number} def fallback
 * @returns {number} number
 */
function clampNum(val, min, max, step, def) {
	const n = Number(val);
	if (val === '' || val === null || val === undefined || !Number.isFinite(n)) {
		return def;
	}
	return Math.min(max, Math.max(min, Math.round(n / step) * step));
}

const TEMP = /** @type {const} */ ({
	type: 'number',
	min: 5,
	max: 35,
	step: 0.5,
	unit: '°C',
	xs: 12,
	sm: 6,
	newLine: true,
});
const MINUTES = /** @type {const} */ ({ type: 'number', min: 1, max: 1440, step: 1, unit: 'min', xs: 12, sm: 6 });
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Card functions of the thermostats. */
class ThermostatActions {
	/**
	 * @param {ioBroker.Adapter} adapter the adapter (getStateAsync, setStateAsync)
	 * @param {(deviceId: string) => string | null} prefixOf device id relative to the namespace, null if unknown
	 * @param {(deviceId: string, context: ActionContext) => Promise<ActionResult>} editSchedule page of the weekly schedule
	 */
	constructor(adapter, prefixOf, editSchedule) {
		this.adapter = adapter;
		this.prefixOf = prefixOf;
		this.editSchedule = editSchedule;
	}

	/**
	 * @param {{mode?: unknown}} [state] regulation mode when the cards are loaded: its icon is green
	 * @returns {object[]} the functions as Device Manager actions
	 */
	list(state = {}) {
		const active = ACTION_OF_MODE[/** @type {keyof typeof ACTION_OF_MODE} */ (Number(state.mode))];
		/**
		 * @param {string} id action id
		 * @param {Parameters<typeof icon>[0]} name icon name
		 * @param {{en: string, de: string}} description tooltip
		 * @param {(prefix: string, context: ActionContext, deviceId: string) => Promise<ActionResult | void>} fn function
		 * @returns {object} action
		 */
		const action = (id, name, description, fn) => ({
			id,
			icon: icon(name, id === active ? 'ok' : 'info'),
			description:
				id === active ? { en: `${description.en} (active)`, de: `${description.de} (aktiv)` } : description,
			handler: (deviceId, context) => this._run(deviceId, context, fn),
		});
		return [
			action('manual', 'manual', { en: 'Manual', de: 'Manuell' }, this._manual),
			action('comfort', 'comfort', { en: 'Comfort', de: 'Komfort' }, this._comfort),
			action('boost', 'rocket', { en: 'Boost', de: 'Boost' }, this._boost),
			action('followSchedule', 'schedule', { en: 'Schedule mode', de: 'Zeitplan-Modus' }, this._schedule),
			action('eco', 'eco', { en: 'Eco', de: 'Eco' }, this._eco),
			action('frostProtection', 'frost', { en: 'Frost protection', de: 'Frostschutz' }, this._frostProtection),
			action('vacation', 'flight', { en: 'Vacation', de: 'Urlaub' }, this._vacation),
			action('schedule', 'calendar', { en: 'Weekly schedule', de: 'Wochenplan' }, (p, ctx, id) =>
				this.editSchedule(id, ctx),
			),
			action('rename', 'edit', { en: 'Rename', de: 'Umbenennen' }, this._rename),
			action('flash', 'bulb', { en: 'Flash the display', de: 'Display blinken lassen' }, this._flash),
		];
	}

	/**
	 * Runs a function after checking that the thermostat takes commands: online in the cloud or
	 * connected locally. The adapter blocks writes otherwise.
	 *
	 * @param {string} deviceId device id `groupId/thermostatId`
	 * @param {ActionContext} context action context
	 * @param {(prefix: string, context: ActionContext, deviceId: string) => Promise<ActionResult | void>} fn function
	 * @returns {Promise<object>} what the Device Manager reloads: the cards after a mode change, else nothing
	 */
	async _run(deviceId, context, fn) {
		const prefix = this.prefixOf(deviceId);
		if (!prefix) {
			return NONE;
		}
		const connection = await this._val(prefix, 'info.connection');
		if ((await this._val(prefix, 'online')) !== true && connection !== 'relay' && connection !== 'local') {
			await context.showMessage({
				en: 'The thermostat is offline and not connected locally.',
				de: 'Das Thermostat ist offline und nicht lokal verbunden.',
			});
			return NONE;
		}
		const result = await fn.call(this, prefix, context, deviceId);
		if (!result || typeof result.mode !== 'number') {
			return result && result.refresh ? result : NONE;
		}
		// the cards show the active mode in its icon: wait for the thermostat to report it, then reload
		for (let waited = 0; waited < MODE_WAIT_MS; waited += MODE_POLL_MS) {
			await new Promise(resolve => this.adapter.setTimeout(() => resolve(undefined), MODE_POLL_MS));
			if (Number(await this._val(prefix, 'regulationMode')) === result.mode) {
				break;
			}
		}
		return RELOAD;
	}

	/**
	 * @param {string} prefix thermostat device id
	 * @param {string} suffix state below the thermostat
	 * @returns {Promise<ioBroker.StateValue | undefined>} value or undefined
	 */
	async _val(prefix, suffix) {
		const st = await this.adapter.getStateAsync(`${prefix}.${suffix}`);
		return st ? st.val : undefined;
	}

	/**
	 * Stores the values of a mode (ack true), then presses its apply button (ack false).
	 *
	 * @param {string} prefix thermostat device id
	 * @param {string} mode apply folder
	 * @param {Record<string, ioBroker.StateValue>} [values] states of the folder
	 * @returns {Promise<{mode?: number}>} the regulation mode the thermostat changes to, if any
	 */
	async _apply(prefix, mode, values = {}) {
		for (const [key, val] of Object.entries(values)) {
			await this.adapter.setStateAsync(`${prefix}.apply.${mode}.${key}`, { val, ack: true });
		}
		await this.adapter.setStateAsync(`${prefix}.apply.${mode}.apply`, { val: true, ack: false });
		return { mode: MODE_OF[/** @type {keyof typeof MODE_OF} */ (mode)] };
	}

	/**
	 * Holds a setpoint (mode 3).
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _manual(prefix, context) {
		const setpoint =
			(await this._val(prefix, 'apply.manual.setpoint')) ?? (await this._val(prefix, 'setpoint.manual')) ?? 21;
		const result = await context.showForm(
			{
				type: 'panel',
				items: {
					_bar: bar({ en: 'Hold a temperature', de: 'Temperatur halten' }),
					setpoint: { ...TEMP, label: { en: 'Setpoint', de: 'Sollwert' } },
				},
			},
			{
				data: { setpoint },
				title: { en: 'Manual', de: 'Manuell' },
				buttons: buttons({ en: 'Apply', de: 'Anwenden' }),
				ignoreApplyDisabled: true,
				maxWidth: 'xs',
			},
		);
		if (result) {
			return this._apply(prefix, 'manual', { setpoint: clampNum(result.setpoint, 5, 35, 0.5, Number(setpoint)) });
		}
	}

	/**
	 * Comfort temperature for a time (mode 2).
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _comfort(prefix, context) {
		const setpoint =
			(await this._val(prefix, 'apply.comfort.setpoint')) ?? (await this._val(prefix, 'setpoint.comfort')) ?? 22;
		const durationMinutes = (await this._val(prefix, 'apply.comfort.durationMinutes')) ?? 180;
		const result = await context.showForm(
			{
				type: 'panel',
				items: {
					_bar: bar({ en: 'Comfort temperature for a time', de: 'Komforttemperatur für eine Zeit' }),
					setpoint: { ...TEMP, min: 12, label: { en: 'Setpoint', de: 'Sollwert' } },
					durationMinutes: { ...MINUTES, label: { en: 'Duration', de: 'Dauer' } },
				},
			},
			{
				data: { setpoint, durationMinutes },
				title: { en: 'Comfort', de: 'Komfort' },
				buttons: buttons({ en: 'Start', de: 'Start' }),
				ignoreApplyDisabled: true,
				maxWidth: 'xs',
			},
		);
		if (result) {
			return this._apply(prefix, 'comfort', {
				setpoint: clampNum(result.setpoint, 12, 35, 0.5, Number(setpoint)),
				durationMinutes: clampNum(result.durationMinutes, 1, 1440, 1, Number(durationMinutes)),
			});
		}
	}

	/**
	 * Full heating for a time (mode 8).
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _boost(prefix, context) {
		const durationMinutes = (await this._val(prefix, 'apply.boost.durationMinutes')) ?? 60;
		const result = await context.showForm(
			{
				type: 'panel',
				items: {
					_bar: bar({
						en: 'Full heating (35 °C) for a time',
						de: 'Volle Heizleistung (35 °C) für eine Zeit',
					}),
					durationMinutes: { ...MINUTES, newLine: true, label: { en: 'Duration', de: 'Dauer' } },
				},
			},
			{
				data: { durationMinutes },
				title: { en: 'Boost', de: 'Boost' },
				buttons: buttons({ en: 'Start', de: 'Start' }),
				ignoreApplyDisabled: true,
				maxWidth: 'xs',
			},
		);
		if (result) {
			return this._apply(prefix, 'boost', {
				durationMinutes: clampNum(result.durationMinutes, 1, 1440, 1, Number(durationMinutes)),
			});
		}
	}

	/**
	 * Follow the weekly schedule (mode 1), after a confirmation.
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _schedule(prefix, context) {
		if (
			await context.showConfirmation({
				en: 'Follow the weekly schedule?',
				de: 'Dem Wochenplan folgen?',
			})
		) {
			return this._apply(prefix, 'schedule');
		}
	}

	/**
	 * Eco mode with 20 °C (mode 9), after a confirmation.
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _eco(prefix, context) {
		if (await context.showConfirmation({ en: 'Switch to eco (20 °C)?', de: 'Eco-Modus (20 °C) einschalten?' })) {
			return this._apply(prefix, 'eco');
		}
	}

	/**
	 * Frost protection with 5 °C (mode 6), after a confirmation.
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _frostProtection(prefix, context) {
		if (
			await context.showConfirmation({
				en: 'Switch to frost protection (5 °C)? It stays on until you choose another mode.',
				de: 'Frostschutz (5 °C) einschalten? Er bleibt an, bis du einen anderen Modus wählst.',
			})
		) {
			return this._apply(prefix, 'frostProtection');
		}
	}

	/**
	 * Vacation: on / off, first and last day. The temperature is the one of the thermostat.
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _vacation(prefix, context) {
		const pick = async key =>
			(await this._val(prefix, `apply.vacation.${key}`)) ?? (await this._val(prefix, `vacation.${key}`));
		const data = {
			enabled: (await pick('enabled')) === true,
			begin: String((await pick('begin')) || '').slice(0, 10),
			end: String((await pick('end')) || '').slice(0, 10),
		};
		/**
		 * @param {ioBroker.StringOrTranslated} label label
		 * @returns {DialogItem} input of a day
		 */
		const day = label => ({
			type: 'text',
			label,
			placeholder: 'YYYY-MM-DD',
			validator: `!data.enabled || /^\\d{4}-\\d{2}-\\d{2}$/.test(data[attr] || '')`,
			validatorErrorText: 'YYYY-MM-DD', // admin accepts only a string here
			xs: 6,
			sm: 6,
		});
		const result = await context.showForm(
			{
				type: 'panel',
				items: {
					_bar: bar({ en: 'Vacation', de: 'Urlaub' }),
					enabled: { type: 'checkbox', label: { en: 'Active', de: 'Aktiv' }, newLine: true, xs: 12 },
					_barDays: bar({ en: 'Period', de: 'Zeitraum' }),
					begin: { ...day({ en: 'Begin', de: 'Beginn' }), newLine: true },
					end: day({ en: 'End', de: 'Ende' }),
				},
			},
			{
				data,
				title: { en: 'Vacation', de: 'Urlaub' },
				buttons: buttons({ en: 'Apply', de: 'Anwenden' }),
				maxWidth: 'xs',
			},
		);
		if (!result) {
			return;
		}
		/** @type {Record<string, ioBroker.StateValue>} */
		const values = { enabled: result.enabled === true };
		for (const key of ['begin', 'end']) {
			if (DAY_RE.test(String(result[key] || ''))) {
				values[key] = String(result[key]);
			}
		}
		const applied = await this._apply(prefix, 'vacation', values);
		// the vacation mode starts only on its first day
		const today = new Date().toISOString().slice(0, 10);
		const begins = values.enabled === true && (!values.begin || String(values.begin) <= today);
		return begins ? applied : {};
	}

	/**
	 * Lets the display flash, to find the thermostat; changes nothing, so without a question.
	 *
	 * @param {string} prefix thermostat device id
	 * @returns {Promise<{mode?: number}>} no change of the mode
	 */
	async _flash(prefix) {
		return this._apply(prefix, 'flash');
	}

	/**
	 * Renames the thermostat.
	 *
	 * @param {string} prefix thermostat device id
	 * @param {ActionContext} context action context
	 * @returns {Promise<{mode?: number} | void>} the regulation mode the thermostat changes to, if any
	 */
	async _rename(prefix, context) {
		const value = String(
			(await this._val(prefix, 'apply.name.value')) || (await this._val(prefix, 'info.thermostatName')) || '',
		);
		const result = await context.showForm(
			{
				type: 'panel',
				items: {
					_bar: bar({ en: 'Name of the thermostat', de: 'Name des Thermostats' }),
					value: { type: 'text', label: { en: 'Name', de: 'Name' }, newLine: true, xs: 12, maxLength: 64 },
				},
			},
			{
				data: { value },
				title: { en: 'Rename', de: 'Umbenennen' },
				buttons: buttons({ en: 'Rename', de: 'Umbenennen' }),
				maxWidth: 'xs',
			},
		);
		const name = String(result?.value ?? '').trim();
		if (result && name && name !== value) {
			await this._apply(prefix, 'name', { value: name });
			return {};
		}
	}
}

module.exports = { ThermostatActions };
