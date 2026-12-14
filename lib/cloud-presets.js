'use strict';

// ============================================================================
// Known cloud accounts of the WD5 series, one per app / brand.
//
// The apps share one API key and differ in OWD5 host and customer ID. The
// admin offers them as presets; the jsonConfig fills the fields from the same
// table (a unit test keeps both in sync).
// ============================================================================

/** Value of the preset select for hand-entered values. */
const CUSTOM_CLOUD_PRESET = 'custom';

/** API key shared by all WD5 apps. */
const WD5_APP_KEY = 'f219aab4-9ac0-4343-8422-b72203e2fac9';

/** @type {Readonly<Record<string, {baseUrlOwd5: string, customerId: number}>>} */
const CLOUD_PRESETS = Object.freeze({
	// Schlüter HEAT CONTROL (Europe, DITRA-HEAT-E-WiFi and DITRA-HEAT-E-R6)
	sl003: { baseUrlOwd5: 'https://owd5-sl003-app.ojelectronics.com', customerId: 3 },
	// OJ Microline (OWD5 app)
	oj001: { baseUrlOwd5: 'https://owd5-oj001-app.ojelectronics.com', customerId: 1 },
	// SWATT; same host as the OJ Microline app, own customer ID
	swatt: { baseUrlOwd5: 'https://owd5-oj001-app.ojelectronics.com', customerId: 99 },
	// Microtemp
	mh015: { baseUrlOwd5: 'https://owd5-mh015-app.ojelectronics.com', customerId: 111 },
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
 * Preset matching the OWD5 base URL, customer ID and API key, or `custom`.
 *
 * @param {Record<string, unknown>} native instance `native`
 * @returns {string} preset key
 */
function cloudPresetFor(native) {
	const url = normalizeUrl(native.baseUrlOwd5);
	const customerId = Math.trunc(Number(native.customerId));
	if (String(native.appKey ?? '').trim() !== WD5_APP_KEY) {
		return CUSTOM_CLOUD_PRESET;
	}
	for (const [key, preset] of Object.entries(CLOUD_PRESETS)) {
		if (preset.baseUrlOwd5 === url && preset.customerId === customerId) {
			return key;
		}
	}
	return CUSTOM_CLOUD_PRESET;
}

/**
 * Keeps the cloud preset consistent with the stored URL, customer ID and key.
 *
 * The admin writes these fields whenever a preset is chosen, so they only
 * disagree after an upgrade added the preset's default to existing settings.
 * The stored values win: the preset is set to the matching one or to
 * `custom`, so the admin never overwrites a working login.
 *
 * @param {Record<string, unknown> | null | undefined} native instance `native`
 * @returns {{ changed: boolean, native: Record<string, unknown> }} reconciled copy
 */
function reconcileCloudPreset(native) {
	const result = { ...(native || {}) };
	const preset = String(result.cloudPreset ?? '');
	if (preset === CUSTOM_CLOUD_PRESET) {
		return { changed: false, native: result };
	}
	const matching = cloudPresetFor(result);
	if (preset === matching) {
		return { changed: false, native: result };
	}
	result.cloudPreset = matching;
	return { changed: true, native: result };
}

module.exports = { CUSTOM_CLOUD_PRESET, WD5_APP_KEY, CLOUD_PRESETS, cloudPresetFor, reconcileCloudPreset };
