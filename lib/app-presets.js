'use strict';

// ============================================================================
// Known apps / regions of the OJ thermostats.
//
// One choice in the admin sets both the cloud login (OWD5 host, customer ID,
// API key) and the device gateway the thermostat connects to (local control),
// so the two can never point at different apps. The jsonConfig fills the
// fields from the same table (a unit test keeps both in sync).
// ============================================================================

/** Value of the preset select for hand-entered values. */
const CUSTOM_PRESET = 'custom';

/** API key shared by all WD5 apps. */
const WD5_APP_KEY = 'f219aab4-9ac0-4343-8422-b72203e2fac9';

/**
 * `cloud` is null where the OWD5 cloud values are not known (WG4): the
 * cloud fields stay as the user entered them.
 *
 * @type {Readonly<Record<string, {cloud: {baseUrlOwd5: string, customerId: number}|null, gateway: {host: string, port: number}}>>}
 */
const APP_PRESETS = Object.freeze({
	// Schlüter HEAT CONTROL, Europe (DITRA-HEAT-E-WiFi, DITRA-HEAT-E-R6)
	sl003: {
		cloud: { baseUrlOwd5: 'https://owd5-sl003-app.ojelectronics.com', customerId: 3 },
		gateway: { host: 'owd5-sl003-thermostat.ojelectronics.com', port: 9513 },
	},
	// OJ Microline app (OWD5)
	oj001: {
		cloud: { baseUrlOwd5: 'https://owd5-oj001-app.ojelectronics.com', customerId: 1 },
		gateway: { host: 'owd5-oj001-thermostat.ojelectronics.com', port: 9513 },
	},
	// SWATT app; cloud host shared with the OJ Microline app
	swatt: {
		cloud: { baseUrlOwd5: 'https://owd5-oj001-app.ojelectronics.com', customerId: 99 },
		gateway: { host: 'owd5-r1099-thermostat.ojelectronics.com', port: 9513 },
	},
	// OJ Microline (mythermostat.info) and Schlüter in North America
	'wg4-na': {
		cloud: null,
		gateway: { host: 'na-thermos.ojelectronics.com', port: 9533 },
	},
});

/**
 * @param {unknown} url base URL
 * @returns {string} lower case, without trailing slashes
 */
function normalizeUrl(url) {
	return String(url || '')
		.trim()
		.replace(/\/+$/, '')
		.toLowerCase();
}

/**
 * Whether the stored values are exactly those of a preset.
 *
 * @param {string} key preset key
 * @param {Record<string, unknown>} native instance `native`
 * @returns {boolean} values match
 */
function matchesPreset(key, native) {
	const preset = APP_PRESETS[key];
	if (!preset) {
		return false;
	}
	const host = String(native.localUpstreamHost || '')
		.trim()
		.toLowerCase();
	if (host !== preset.gateway.host || Math.trunc(Number(native.localUpstreamPort)) !== preset.gateway.port) {
		return false;
	}
	if (!preset.cloud) {
		return true;
	}
	return (
		normalizeUrl(native.baseUrlOwd5) === preset.cloud.baseUrlOwd5 &&
		Math.trunc(Number(native.customerId)) === preset.cloud.customerId &&
		String(native.appKey ?? '').trim() === WD5_APP_KEY
	);
}

/**
 * Preset matching the stored cloud and device gateway values, or `custom`.
 *
 * @param {Record<string, unknown>} native instance `native`
 * @returns {string} preset key
 */
function presetFor(native) {
	return Object.keys(APP_PRESETS).find(key => matchesPreset(key, native)) || CUSTOM_PRESET;
}

/**
 * Keeps the preset consistent with the stored values.
 *
 * The admin writes the values whenever a preset is chosen, so they only
 * disagree after an upgrade added the preset's default to existing settings.
 * The stored values win: the preset is set to the matching one or to
 * `custom`, so the admin never overwrites a working login or gateway.
 *
 * @param {Record<string, unknown> | null | undefined} native instance `native`
 * @returns {{ changed: boolean, native: Record<string, unknown> }} reconciled copy
 */
function reconcilePreset(native) {
	const result = { ...(native || {}) };
	const preset = String(result.appPreset ?? '');
	if (preset === CUSTOM_PRESET || matchesPreset(preset, result)) {
		return { changed: false, native: result };
	}
	result.appPreset = presetFor(result);
	return { changed: true, native: result };
}

module.exports = { CUSTOM_PRESET, WD5_APP_KEY, APP_PRESETS, presetFor, reconcilePreset };
