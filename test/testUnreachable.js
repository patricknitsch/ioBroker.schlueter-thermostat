'use strict';

const assert = require('node:assert/strict');
const { writeThermostatStates } = require('../lib/writers');
const { ensureThermostatObjects } = require('../lib/objects');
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
