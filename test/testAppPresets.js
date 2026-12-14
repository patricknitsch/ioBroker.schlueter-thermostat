'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { CUSTOM_PRESET, WD5_APP_KEY, APP_PRESETS, presetFor, reconcilePreset } = require('../lib/app-presets');

const jsonConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'admin', 'jsonConfig.json'), 'utf8'));
const ioPackage = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'io-package.json'), 'utf8'));
const items = { ...jsonConfig.items.tabMain.items, ...jsonConfig.items.tabLocal.items };

/**
 * Evaluates a jsonConfig expression like the admin does (`data` in scope).
 *
 * @param {string} expr expression
 * @param {Record<string, unknown>} data form data
 * @returns {unknown} result
 */
function evaluate(expr, data) {
	return new Function('data', `return ${expr};`)(data);
}

/**
 * @param {string} key item key
 * @param {Record<string, unknown>} data form data
 * @returns {unknown} calculated value
 */
function calculate(key, data) {
	return evaluate(items[key].onChange.calculateFunc, data);
}

/**
 * Stored values of a preset, as the admin writes them.
 *
 * @param {string} key preset key
 * @returns {Record<string, unknown>} native
 */
function nativeOf(key) {
	const p = APP_PRESETS[key];
	return {
		appPreset: key,
		baseUrlOwd5: p.cloud?.baseUrlOwd5 ?? 'https://example.invalid',
		customerId: p.cloud?.customerId ?? 7,
		appKey: WD5_APP_KEY,
		localUpstreamHost: p.gateway.host,
		localUpstreamPort: p.gateway.port,
	};
}

describe('app-presets', () => {
	it('knows the apps / regions with cloud and device gateway', () => {
		assert.deepEqual(
			Object.entries(APP_PRESETS).map(
				([key, p]) =>
					`${key} ${p.cloud ? `${p.cloud.baseUrlOwd5} ${p.cloud.customerId}` : '-'} ${p.gateway.host}:${p.gateway.port}`,
			),
			[
				'sl003 https://owd5-sl003-app.ojelectronics.com 3 owd5-sl003-thermostat.ojelectronics.com:9513',
				'oj001 https://owd5-oj001-app.ojelectronics.com 1 owd5-oj001-thermostat.ojelectronics.com:9513',
				'swatt https://owd5-oj001-app.ojelectronics.com 99 owd5-r1099-thermostat.ojelectronics.com:9513',
				'wg4-na - na-thermos.ojelectronics.com:9533',
			],
		);
	});

	it('finds the preset of the stored values', () => {
		for (const key of Object.keys(APP_PRESETS)) {
			assert.equal(presetFor(nativeOf(key)), key);
		}
		assert.equal(
			presetFor({
				...nativeOf('sl003'),
				baseUrlOwd5: 'https://OWD5-SL003-app.ojelectronics.com/',
				customerId: '3',
			}),
			'sl003',
		);
		// cloud and gateway of different apps
		assert.equal(
			presetFor({ ...nativeOf('sl003'), localUpstreamHost: 'owd5-oj001-thermostat.ojelectronics.com' }),
			CUSTOM_PRESET,
		);
		// the former defaults (Microtemp host with the Schlüter customer ID)
		assert.equal(
			presetFor({ ...nativeOf('sl003'), baseUrlOwd5: 'https://owd5-mh015-app.ojelectronics.com' }),
			CUSTOM_PRESET,
		);
		assert.equal(presetFor({ ...nativeOf('sl003'), appKey: 'other' }), CUSTOM_PRESET);
		// WG4: any cloud values
		assert.equal(presetFor({ ...nativeOf('wg4-na'), appKey: 'other' }), 'wg4-na');
	});

	describe('reconcilePreset', () => {
		it('keeps the defaults of io-package.json', () => {
			assert.equal(ioPackage.native.appPreset, 'sl003');
			assert.equal(reconcilePreset(ioPackage.native).changed, false);
		});

		it('keeps "custom" whatever the values', () => {
			assert.equal(reconcilePreset({ ...nativeOf('oj001'), appPreset: 'custom' }).changed, false);
		});

		it('switches the preset added by an upgrade to "custom" for existing values', () => {
			const before = { ...nativeOf('sl003'), baseUrlOwd5: 'https://owd5-mh015-app.ojelectronics.com' };
			const { changed, native } = reconcilePreset(before);
			assert.equal(changed, true);
			assert.deepEqual(native, { ...before, appPreset: 'custom' });
		});

		it('sets a missing preset from matching values', () => {
			const { appPreset, ...rest } = nativeOf('swatt');
			const { changed, native } = reconcilePreset(rest);
			assert.equal(changed, true);
			assert.equal(native.appPreset, appPreset);
		});
	});

	describe('admin', () => {
		it('offers every preset and "custom", with the defaults of io-package.json', () => {
			assert.deepEqual(
				items.appPreset.options.map(o => o.value),
				[...Object.keys(APP_PRESETS), CUSTOM_PRESET],
			);
			assert.equal(items.appPreset.default, ioPackage.native.appPreset);
			for (const key of [
				'baseUrlOwd5',
				'customerId',
				'appKey',
				'localUpstreamHost',
				'localUpstreamPort',
				'localListenPort',
			]) {
				assert.equal(items[key].default, ioPackage.native[key], key);
			}
			assert.equal(presetFor(ioPackage.native), 'sl003');
		});

		it('fills cloud and device gateway from the chosen preset', () => {
			for (const [key, p] of Object.entries(APP_PRESETS)) {
				const data = {
					appPreset: key,
					baseUrlOwd5: 'own',
					customerId: 42,
					appKey: 'own-key',
					localUpstreamHost: 'own-host',
					localUpstreamPort: 1,
					localListenPort: 2,
				};
				assert.equal(calculate('baseUrlOwd5', data), p.cloud ? p.cloud.baseUrlOwd5 : 'own', key);
				assert.equal(calculate('customerId', data), p.cloud ? p.cloud.customerId : 42, key);
				assert.equal(calculate('appKey', data), p.cloud ? WD5_APP_KEY : 'own-key', key);
				assert.equal(calculate('localUpstreamHost', data), p.gateway.host, key);
				assert.equal(calculate('localUpstreamPort', data), p.gateway.port, key);
				assert.equal(calculate('localListenPort', data), p.gateway.port, key);
				assert.equal(evaluate(items.baseUrlOwd5.disabled, data), !!p.cloud, key);
				assert.equal(evaluate(items.localUpstreamHost.disabled, data), true, key);
			}
		});

		it('keeps and unlocks hand-entered values for "custom"', () => {
			const data = {
				appPreset: 'custom',
				baseUrlOwd5: 'https://example.invalid',
				customerId: 42,
				appKey: 'own',
				localUpstreamHost: 'gateway.example',
				localUpstreamPort: 1234,
				localListenPort: 4321,
			};
			for (const [key, value] of Object.entries(data)) {
				if (key !== 'appPreset') {
					assert.equal(calculate(key, data), value, key);
					assert.equal(evaluate(items[key].disabled || 'false', data), false, key);
				}
			}
		});
	});
});
