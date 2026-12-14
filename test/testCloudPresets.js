'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {
	CUSTOM_CLOUD_PRESET,
	WD5_APP_KEY,
	CLOUD_PRESETS,
	cloudPresetFor,
	reconcileCloudPreset,
} = require('../lib/cloud-presets');

const jsonConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'admin', 'jsonConfig.json'), 'utf8'));
const ioPackage = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'io-package.json'), 'utf8'));
const mainItems = jsonConfig.items.tabMain.items;

/**
 * Evaluates a jsonConfig calculateFunc like the admin does (`data` in scope).
 *
 * @param {string} key item key
 * @param {Record<string, unknown>} data form data
 * @returns {unknown} calculated value
 */
function calculate(key, data) {
	return new Function('data', `return ${mainItems[key].onChange.calculateFunc};`)(data);
}

describe('cloud-presets', () => {
	it('knows the WD5 apps', () => {
		assert.deepEqual(
			Object.values(CLOUD_PRESETS).map(p => `${p.baseUrlOwd5} ${p.customerId}`),
			[
				'https://owd5-sl003-app.ojelectronics.com 3',
				'https://owd5-oj001-app.ojelectronics.com 1',
				'https://owd5-oj001-app.ojelectronics.com 99',
				'https://owd5-mh015-app.ojelectronics.com 111',
			],
		);
	});

	it('finds the preset of URL, customer ID and API key', () => {
		const base = { appKey: WD5_APP_KEY };
		assert.equal(
			cloudPresetFor({ ...base, baseUrlOwd5: 'https://OWD5-SL003-app.ojelectronics.com/', customerId: '3' }),
			'sl003',
		);
		assert.equal(
			cloudPresetFor({ ...base, baseUrlOwd5: 'https://owd5-oj001-app.ojelectronics.com', customerId: 99 }),
			'swatt',
		);
		// the former default (Microtemp host with the Schlüter customer ID) is no preset
		assert.equal(
			cloudPresetFor({ ...base, baseUrlOwd5: 'https://owd5-mh015-app.ojelectronics.com', customerId: 3 }),
			CUSTOM_CLOUD_PRESET,
		);
		assert.equal(
			cloudPresetFor({ appKey: 'other', baseUrlOwd5: 'https://owd5-sl003-app.ojelectronics.com', customerId: 3 }),
			CUSTOM_CLOUD_PRESET,
		);
	});

	describe('reconcileCloudPreset', () => {
		it('keeps the defaults of io-package.json', () => {
			assert.equal(reconcileCloudPreset(ioPackage.native).changed, false);
		});

		it('keeps "custom" whatever the values', () => {
			const native = {
				cloudPreset: 'custom',
				baseUrlOwd5: 'https://owd5-sl003-app.ojelectronics.com',
				customerId: 3,
				appKey: WD5_APP_KEY,
			};
			assert.equal(reconcileCloudPreset(native).changed, false);
		});

		it('switches the preset added by an upgrade to "custom" for existing values', () => {
			const { changed, native } = reconcileCloudPreset({
				cloudPreset: 'sl003',
				baseUrlOwd5: 'https://owd5-mh015-app.ojelectronics.com',
				customerId: 3,
				appKey: WD5_APP_KEY,
			});
			assert.equal(changed, true);
			assert.equal(native.cloudPreset, 'custom');
			assert.equal(native.baseUrlOwd5, 'https://owd5-mh015-app.ojelectronics.com');
			assert.equal(native.customerId, 3);
		});

		it('sets a missing preset from matching values', () => {
			const { changed, native } = reconcileCloudPreset({
				baseUrlOwd5: 'https://owd5-mh015-app.ojelectronics.com',
				customerId: 111,
				appKey: WD5_APP_KEY,
			});
			assert.equal(changed, true);
			assert.equal(native.cloudPreset, 'mh015');
		});
	});

	describe('admin', () => {
		it('offers every preset and "custom", with the defaults of io-package.json', () => {
			const preset = mainItems.cloudPreset;
			assert.deepEqual(
				preset.options.map(o => o.value),
				[...Object.keys(CLOUD_PRESETS), CUSTOM_CLOUD_PRESET],
			);
			assert.equal(preset.default, ioPackage.native.cloudPreset);
			assert.equal(mainItems.baseUrlOwd5.default, ioPackage.native.baseUrlOwd5);
			assert.equal(mainItems.customerId.default, ioPackage.native.customerId);
			assert.equal(mainItems.appKey.default, WD5_APP_KEY);
		});

		it('fills URL, customer ID and API key from the chosen preset', () => {
			for (const [key, preset] of Object.entries(CLOUD_PRESETS)) {
				const data = { cloudPreset: key, baseUrlOwd5: 'x', customerId: 0, appKey: 'y' };
				assert.equal(calculate('baseUrlOwd5', data), preset.baseUrlOwd5, key);
				assert.equal(calculate('customerId', data), preset.customerId, key);
				assert.equal(calculate('appKey', data), WD5_APP_KEY, key);
			}
		});

		it('keeps hand-entered values for "custom"', () => {
			const data = {
				cloudPreset: 'custom',
				baseUrlOwd5: 'https://example.invalid',
				customerId: 42,
				appKey: 'own',
			};
			assert.equal(calculate('baseUrlOwd5', data), 'https://example.invalid');
			assert.equal(calculate('customerId', data), 42);
			assert.equal(calculate('appKey', data), 'own');
		});
	});
});
