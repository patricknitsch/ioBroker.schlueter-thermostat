'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { CUSTOM_PRESET, VENDOR_GATEWAYS, presetFor, reconcilePreset } = require('../lib/local/vendor-gateways');

const jsonConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'admin', 'jsonConfig.json'), 'utf8'));
const ioPackage = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'io-package.json'), 'utf8'));
const localItems = jsonConfig.items.tabLocal.items;

/**
 * Evaluates a jsonConfig calculateFunc like the admin does (`data` in scope).
 *
 * @param {string} key item key
 * @param {Record<string, unknown>} data form data
 * @returns {unknown} calculated value
 */
function calculate(key, data) {
	return new Function('data', `return ${localItems[key].onChange.calculateFunc};`)(data);
}

describe('vendor-gateways', () => {
	it('knows the device gateways of all apps / regions', () => {
		assert.deepEqual(
			Object.values(VENDOR_GATEWAYS).map(gw => `${gw.series} ${gw.host}:${gw.port}`),
			[
				'WD5 owd5-sl003-thermostat.ojelectronics.com:9513',
				'WD5 owd5-oj001-thermostat.ojelectronics.com:9513',
				'WD5 owd5-r1099-thermostat.ojelectronics.com:9513',
				'WG4 na-thermos.ojelectronics.com:9533',
			],
		);
	});

	it('finds the preset of a hostname and port', () => {
		assert.equal(presetFor('owd5-oj001-thermostat.ojelectronics.com', 9513), 'owd5-oj001');
		assert.equal(presetFor(' NA-Thermos.ojelectronics.com ', '9533'), 'wg4-na');
		assert.equal(presetFor('na-thermos.ojelectronics.com', 9513), CUSTOM_PRESET);
		assert.equal(presetFor('gateway.example', 9513), CUSTOM_PRESET);
		assert.equal(presetFor('', 0), CUSTOM_PRESET);
	});

	describe('reconcilePreset', () => {
		it('keeps a preset that matches hostname and port', () => {
			const native = {
				localUpstreamPreset: 'wg4-na',
				localUpstreamHost: 'na-thermos.ojelectronics.com',
				localUpstreamPort: 9533,
			};
			assert.deepEqual(reconcilePreset(native), { changed: false, native });
		});

		it('keeps "custom" whatever the hostname', () => {
			const native = {
				localUpstreamPreset: 'custom',
				localUpstreamHost: 'owd5-sl003-thermostat.ojelectronics.com',
				localUpstreamPort: 9513,
			};
			assert.equal(reconcilePreset(native).changed, false);
		});

		it('switches a default preset added by an upgrade to "custom" for a hand-entered hostname', () => {
			const { changed, native } = reconcilePreset({
				localUpstreamPreset: 'owd5-sl003',
				localUpstreamHost: 'gateway.example',
				localUpstreamPort: 1234,
			});
			assert.equal(changed, true);
			assert.equal(native.localUpstreamPreset, 'custom');
			assert.equal(native.localUpstreamHost, 'gateway.example');
			assert.equal(native.localUpstreamPort, 1234);
		});

		it('sets a missing preset from the hostname', () => {
			const { changed, native } = reconcilePreset({
				localUpstreamHost: 'owd5-r1099-thermostat.ojelectronics.com',
				localUpstreamPort: 9513,
			});
			assert.equal(changed, true);
			assert.equal(native.localUpstreamPreset, 'owd5-r1099');
		});

		it('changes nothing with the defaults of io-package.json', () => {
			assert.equal(reconcilePreset(ioPackage.native).changed, false);
		});
	});

	describe('admin', () => {
		it('offers every preset and "custom", with the same default as io-package.json', () => {
			const preset = localItems.localUpstreamPreset;
			assert.deepEqual(
				preset.options.map(o => o.value),
				[...Object.keys(VENDOR_GATEWAYS), CUSTOM_PRESET],
			);
			assert.equal(preset.default, ioPackage.native.localUpstreamPreset);
		});

		it('fills hostname and ports from the chosen preset', () => {
			for (const [key, gw] of Object.entries(VENDOR_GATEWAYS)) {
				const data = {
					localUpstreamPreset: key,
					localUpstreamHost: 'x',
					localUpstreamPort: 1,
					localListenPort: 2,
				};
				assert.equal(calculate('localUpstreamHost', data), gw.host, key);
				assert.equal(calculate('localUpstreamPort', data), gw.port, key);
				assert.equal(calculate('localListenPort', data), gw.port, key);
			}
		});

		it('keeps hand-entered values for "custom"', () => {
			const data = {
				localUpstreamPreset: 'custom',
				localUpstreamHost: 'gateway.example',
				localUpstreamPort: 1234,
				localListenPort: 4321,
			};
			assert.equal(calculate('localUpstreamHost', data), 'gateway.example');
			assert.equal(calculate('localUpstreamPort', data), 1234);
			assert.equal(calculate('localListenPort', data), 4321);
		});
	});
});
