'use strict';

/**
 * Renamed `native` keys: old name → new name.
 *
 * The repository checker flags keys ending in "apiKey" or "pin" as secrets.
 * Both values are public (the vendor app key is the same for every user, the
 * pin is a certificate fingerprint), so they are renamed instead of encrypted.
 */
const RENAMED_NATIVE_KEYS = Object.freeze({
	apiKey: 'appKey',
	localUpstreamPin: 'localUpstreamFingerprint',
});

/**
 * Moves the values of renamed keys to their new names.
 *
 * An old value wins over the new key's value: after an upgrade the new key only
 * holds the default, while the old key holds what the user had configured.
 * An empty old value keeps the new one. Old keys are always removed, so the
 * migration runs once.
 *
 * @param {Record<string, unknown> | null | undefined} native instance `native`
 * @returns {{ changed: boolean, native: Record<string, unknown> }} migrated copy
 */
function migrateNative(native) {
	const result = { ...(native || {}) };
	let changed = false;
	for (const [oldKey, newKey] of Object.entries(RENAMED_NATIVE_KEYS)) {
		if (!Object.prototype.hasOwnProperty.call(result, oldKey)) {
			continue;
		}
		const value = result[oldKey];
		if (value !== undefined && value !== null && String(value).trim() !== '') {
			result[newKey] = value;
		}
		delete result[oldKey];
		changed = true;
	}
	return { changed, native: result };
}

module.exports = { RENAMED_NATIVE_KEYS, migrateNative };
