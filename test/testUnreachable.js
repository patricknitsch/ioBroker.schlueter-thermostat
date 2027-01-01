'use strict';

const assert = require('node:assert/strict');
const { writeThermostatStates } = require('../lib/writers');
const { ensureThermostatObjects, removeMovedStates } = require('../lib/objects');
const { LocalManager } = require('../lib/local-manager');

const DEV = 'groups.1.thermostats.2';

/**
 * Adapter stand-in that records objects and state values.
 *
 * @param {object} [config] adapter config
 */
function makeAdapter(config = {}) {
	const objects = {};
	const written = {};
	const adapter = {
		config,
		namespace: 'schlueter-thermostat.0',
		log: { debug() {}, info() {}, warn() {}, error() {} },
		safeGetObject: async id => objects[id] || null,
		safeSetObject: async (id, obj) => {
			objects[id] = obj;
		},
		safeSetObjectNotExists: async (id, obj) => {
			if (!objects[id]) {
				objects[id] = obj;
			}
		},
		safeSetState: (id, st) => (written[id] = st.val),
		getStateAsync: async () => null,
	};
	return { adapter, objects, written };
}

describe('unreachable state (indicator.maintenance.unreach)', () => {
	it('is created next to online with role indicator.maintenance.unreach', async () => {
		const { adapter, objects } = makeAdapter();
		await ensureThermostatObjects(adapter, DEV, {}, 'Bad');
		assert.equal(objects[`${DEV}.online`].common.role, 'indicator.reachable');
		assert.equal(objects[`${DEV}.unreachable`].common.role, 'indicator.maintenance.unreach');
		assert.equal(objects[`${DEV}.unreachable`].common.type, 'boolean');
		assert.equal(objects[`${DEV}.unreachable`].common.write, false);
	});

	it('is the inverse of the cloud value online', async () => {
		const { adapter, written } = makeAdapter();
		await writeThermostatStates(adapter, DEV, { Online: true }, { comfortEndLocal: null, boostEndLocal: null });
		assert.equal(written[`${DEV}.online`], true);
		assert.equal(written[`${DEV}.unreachable`], false);
		await writeThermostatStates(adapter, DEV, { Online: false }, { comfortEndLocal: null, boostEndLocal: null });
		assert.equal(written[`${DEV}.online`], false);
		assert.equal(written[`${DEV}.unreachable`], true);
	});

	it('writes the settings only the cloud reports, if it does', async () => {
		const { adapter, written, objects } = makeAdapter();
		const ends = { comfortEndLocal: null, boostEndLocal: null };
		await ensureThermostatObjects(adapter, DEV, {}, 'Bad');
		await writeThermostatStates(adapter, DEV, { Online: true }, ends);
		assert.equal(objects[`${DEV}.settings`].type, 'channel');
		for (const id of ['settings.sensorType', 'settings.openWindow', 'settings.adaptiveMode']) {
			assert.equal(objects[`${DEV}.${id}`].common.write, false);
			assert.ok(!(`${DEV}.${id}` in written), id);
		}
		await writeThermostatStates(adapter, DEV, { SensorAppl: 3, OpenWindow: false, AdaptiveMode: true }, ends);
		assert.equal(written[`${DEV}.settings.sensorType`], 3);
		assert.equal(written[`${DEV}.settings.openWindow`], false);
		assert.equal(written[`${DEV}.settings.adaptiveMode`], true);
	});

	it('deletes states that moved into a channel, and nothing else', async () => {
		const { adapter, objects } = makeAdapter();
		/** @type {string[]} */
		const logs = [];
		await ensureThermostatObjects(adapter, DEV, {}, 'Bad');
		const expected = Object.keys(objects).sort();
		for (const id of ['connection', 'softwareVersion', 'thermostatName', 'sensorType']) {
			objects[`${DEV}.${id}`] = { type: 'state', common: {} };
		}
		const host = {
			...adapter,
			log: { ...adapter.log, info: text => logs.push(text) },
			safeDelObject: async id => delete objects[id],
		};
		await removeMovedStates(host, DEV);
		assert.deepEqual(Object.keys(objects).sort(), expected);
		assert.equal(logs.length, 1);
		assert.match(logs[0], /thermostatName → info\.thermostatName/);
		await removeMovedStates(host, DEV);
		assert.equal(logs.length, 1, 'only when something was deleted');
	});

	it('is not written by the cloud poll while the local gateway provides online', async () => {
		const { adapter, written } = makeAdapter();
		await writeThermostatStates(
			adapter,
			DEV,
			{ Online: false },
			{ comfortEndLocal: null, boostEndLocal: null, skip: new Set(['online']) },
		);
		assert.equal(written[`${DEV}.online`], undefined);
		assert.equal(written[`${DEV}.unreachable`], undefined);
	});

	it('follows online of a locally connected thermostat', async () => {
		const { adapter, written } = makeAdapter({ localMode: 'relay' });
		const m = new LocalManager(adapter);
		m.gateway = /** @type {any} */ ({
			connected: ['1021410'],
			isRelayed: () => false,
			allowedSerials: new Set(),
			stop: async () => {},
		});
		m.registerThermostat('1021410', DEV);
		await m._onState('1021410', { online: true, relayed: false });
		assert.equal(written[`${DEV}.online`], true);
		assert.equal(written[`${DEV}.unreachable`], false);
	});
});
