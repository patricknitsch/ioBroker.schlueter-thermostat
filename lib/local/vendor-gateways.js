'use strict';

// ============================================================================
// Known device gateways of the vendor, one per app / region.
//
// The thermostat connects to one fixed hostname and port, which depends on the
// app / customer it belongs to. The admin offers these as presets; the
// jsonConfig fills hostname and ports from the same table (a unit test keeps
// both in sync).
// ============================================================================

/** Value of the preset select for a hand-entered hostname and port. */
const CUSTOM_PRESET = 'custom';

/** @type {Readonly<Record<string, {host: string, port: number, series: string}>>} */
const VENDOR_GATEWAYS = Object.freeze({
	// Schlüter in Europe (customer ID 3)
	'owd5-sl003': { host: 'owd5-sl003-thermostat.ojelectronics.com', port: 9513, series: 'WD5' },
	// OJ Microline app (OWD5, customer ID 1)
	'owd5-oj001': { host: 'owd5-oj001-thermostat.ojelectronics.com', port: 9513, series: 'WD5' },
	// SWATT app (customer ID 99)
	'owd5-r1099': { host: 'owd5-r1099-thermostat.ojelectronics.com', port: 9513, series: 'WD5' },
	// OJ Microline (mythermostat.info) and Schlüter in North America
	'wg4-na': { host: 'na-thermos.ojelectronics.com', port: 9533, series: 'WG4' },
});

/**
 * Preset matching a hostname and port, or `custom`.
 *
 * @param {unknown} host hostname of the device gateway
 * @param {unknown} port port of the device gateway
 * @returns {string} preset key
 */
function presetFor(host, port) {
	const name = String(host || '')
		.trim()
		.toLowerCase();
	const p = Math.trunc(Number(port));
	for (const [key, gw] of Object.entries(VENDOR_GATEWAYS)) {
		if (gw.host === name && gw.port === p) {
			return key;
		}
	}
	return CUSTOM_PRESET;
}

/**
 * Keeps the preset consistent with the stored hostname and port.
 *
 * The admin writes hostname and ports whenever a preset is chosen, so both
 * only disagree after an upgrade added the preset's default to a hand-entered
 * hostname. The hostname wins: the preset is set to the matching one or to
 * `custom`, so the admin never overwrites what the user had configured.
 *
 * @param {Record<string, unknown> | null | undefined} native instance `native`
 * @returns {{ changed: boolean, native: Record<string, unknown> }} reconciled copy
 */
function reconcilePreset(native) {
	const result = { ...(native || {}) };
	const preset = String(result.localUpstreamPreset ?? '');
	const gw = VENDOR_GATEWAYS[preset];
	if (preset === CUSTOM_PRESET && Object.prototype.hasOwnProperty.call(result, 'localUpstreamPreset')) {
		return { changed: false, native: result };
	}
	if (gw && presetFor(result.localUpstreamHost, result.localUpstreamPort) === preset) {
		return { changed: false, native: result };
	}
	result.localUpstreamPreset = presetFor(result.localUpstreamHost, result.localUpstreamPort);
	return { changed: true, native: result };
}

module.exports = { CUSTOM_PRESET, VENDOR_GATEWAYS, presetFor, reconcilePreset };
