'use strict';

const assert = require('node:assert/strict');
const { thermostatIndicators, instanceIndicators } = require('../lib/dm-indicators');

const BASE = 'schlueter-thermostat.0.groups.101254.thermostats.258188';

describe('device manager indicators', () => {
	it('read the thermostat states live', () => {
		const list = thermostatIndicators(BASE, { local: true });
		const byId = Object.fromEntries(list.map(i => [i.id, i]));
		const stateOf = id => /** @type {any} */ (byId[id].value).stateId;
		assert.equal(stateOf('connection'), `${BASE}.info.connection`);
		assert.equal(stateOf('heating'), `${BASE}.heating`);
		assert.equal(stateOf('roomTemperature'), `${BASE}.temperature.room`);
		assert.equal(stateOf('floorTemperature'), `${BASE}.temperature.floor`);
		assert.equal(stateOf('regulationMode'), `${BASE}.regulationMode`);
		assert.equal(stateOf('vacation'), `${BASE}.vacation.enabled`);
		assert.equal(stateOf('energy'), `${BASE}.energy.value0`);
		// "Off" must stay visible
		assert.equal(byId.heating.hideIfEmpty, false);
		// ids are unique
		assert.equal(new Set(list.map(i => i.id)).size, list.length);
	});

	it('names every regulation mode and ends with a catch-all level', () => {
		const mode = thermostatIndicators(BASE, { local: false }).find(i => i.id === 'regulationMode');
		const levels = mode?.levels || [];
		const text = v => /** @type {any} */ (levels.find(l => l.value === v)?.text)?.de;
		assert.equal(text(1), 'Zeitplan');
		assert.equal(text(4), 'Urlaub');
		assert.equal(text(8), 'Boost');
		assert.equal(text(9), 'Eco');
		// every mode shows its own icon in green
		const svg = v => Buffer.from(String(levels.find(l => l.value === v)?.icon).split(',')[1], 'base64').toString();
		for (const v of [1, 2, 3, 4, 6, 8, 9]) {
			assert.match(svg(v), /#4caf50/, String(v));
		}
		assert.notEqual(svg(1), svg(9));
		assert.equal(levels[levels.length - 1].value, undefined);
	});

	it('shows the gateway indicators in the toolbar only with local control', () => {
		// the card always shows cloud / relay / local
		assert.ok(thermostatIndicators(BASE, { local: false }).some(i => i.id === 'connection'));
		assert.deepEqual(
			instanceIndicators('schlueter-thermostat.0', { local: false }).map(i => i.id),
			['cloud'],
		);
		assert.deepEqual(
			instanceIndicators('schlueter-thermostat.0', { local: true, mode: 'relay' }).map(i => i.id),
			['cloud', 'localGateway', 'vendorGateway'],
		);
		// local only has no vendor gateway
		assert.deepEqual(
			instanceIndicators('schlueter-thermostat.0', { local: true, mode: 'local' }).map(i => i.id),
			['cloud', 'localGateway'],
		);
	});

	it('uses valid SVG data URIs as icons', () => {
		for (const ind of [
			...thermostatIndicators(BASE, { local: true }),
			...instanceIndicators('x', { local: true, mode: 'relay' }),
		]) {
			const icons = [ind.icon, ind.iconOn, ...(ind.levels || []).map(l => l.icon)].filter(Boolean);
			for (const uri of icons) {
				assert.match(String(uri), /^data:image\/svg\+xml;base64,/);
				const svg = Buffer.from(String(uri).split(',')[1], 'base64').toString();
				assert.match(svg, /^<svg [^>]*><path fill="#[0-9a-f]{6}" d="[^"]+"\/><\/svg>$/);
			}
		}
	});

	it('shows the energy source that fits the local mode', () => {
		const ids = mode => thermostatIndicators(BASE, { local: mode !== 'off', mode });
		const stateOf = (list, id) => /** @type {any} */ (list.find(i => i.id === id)?.value)?.stateId;

		const cloud = ids('off');
		assert.equal(stateOf(cloud, 'energy'), `${BASE}.energy.value0`);
		assert.ok(!cloud.some(i => i.id === 'energyEstimated'));

		const relay = ids('relay');
		assert.equal(stateOf(relay, 'energy'), `${BASE}.energy.value0`);
		assert.equal(relay.find(i => i.id === 'energyEstimated')?.defaultVisible, false);

		// local only: the cloud gets no data, its energy stands still
		const local = ids('local');
		assert.ok(!local.some(i => i.id === 'energy'));
		assert.equal(stateOf(local, 'energyEstimated'), `${BASE}.energy.estimatedToday`);
		assert.notEqual(local.find(i => i.id === 'energyEstimated')?.defaultVisible, false);
	});
});

describe('device manager indicators: setpoint', () => {
	it('shows the active setpoint', () => {
		const { thermostatIndicators } = require('../lib/dm-indicators');
		const base = 'schlueter-thermostat.0.groups.1.thermostats.2';
		const sp = thermostatIndicators(base, { local: false }).find(i => i.id === 'setpoint');
		assert.equal(/** @type {any} */ (sp?.value).stateId, `${base}.setpoint.active`);
		assert.equal(sp?.showValue, true);
	});
});

describe('device manager indicators: local gateway in the toolbar', () => {
	it('shows connected thermostats, listening without thermostat, and off', () => {
		const { instanceIndicators } = require('../lib/dm-indicators');
		const gw = instanceIndicators('schlueter-thermostat.0', { local: true, mode: 'local' }).find(
			i => i.id === 'localGateway',
		);
		assert.equal(/** @type {any} */ (gw?.value).stateId, 'schlueter-thermostat.0.info.localThermostats');
		assert.equal(gw?.showValue, true);
		const levels = gw?.levels || [];
		// connected: green, count as text (no level text)
		assert.equal(levels[0].min, 1);
		assert.equal(levels[0].text, undefined);
		// listening, nobody connected
		assert.equal(levels[1].value, 0);
		assert.equal(/** @type {any} */ (levels[1].text).de, 'Kein Thermostat');
		// catch-all: not running (-1)
		assert.equal(levels[2].value, undefined);
		assert.equal(/** @type {any} */ (levels[2].text).de, 'Aus');
		assert.notEqual(levels[0].icon, levels[1].icon);
		assert.notEqual(levels[1].icon, levels[2].icon);
	});
});
