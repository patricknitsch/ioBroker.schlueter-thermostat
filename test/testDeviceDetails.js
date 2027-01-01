'use strict';

const assert = require('node:assert/strict');
const { SchlueterDeviceManagement } = require('../lib/device-manager');

describe('device manager details', () => {
	const ns = 'schlueter-thermostat.0';
	const adapter = /** @type {any} */ ({
		namespace: ns,
		config: { localMode: 'relay' },
		on() {},
		getObjectAsync: async () => ({ native: { serialNumber: '1021410' } }),
	});
	const dm = new SchlueterDeviceManagement(adapter);

	it('shows small cards', () => {
		assert.equal(dm.getInstanceInfo().smallCards, true);
	});

	it('shows the details as a compact list: bold points, dimmed details, no controls', async () => {
		const p = `groups.101254.thermostats.258188`;
		/** @type {Record<string, any>} */
		const states = {
			[`${p}.online`]: true,
			[`${p}.info.connection`]: 'relay',
			[`${p}.regulationMode`]: 2,
			[`${p}.endTime.comfort`]: '2026-12-04T21:30:00',
			[`${p}.setpoint.active`]: 24,
			[`${p}.setpoint.manual`]: 21,
			[`${p}.temperature.room`]: 21.44,
			[`${p}.heating`]: false,
			[`${p}.vacation.enabled`]: false,
			[`${p}.vacation.begin`]: '2026-12-20',
		};
		const local = new SchlueterDeviceManagement(
			/** @type {any} */ ({ ...adapter, getStateAsync: async id => (id in states ? { val: states[id] } : null) }),
		);
		const { schema } = /** @type {any} */ (await local['getDeviceDetails']('101254/258188'));
		assert.equal(schema.type, 'panel');
		const items = schema.items;
		const list = Object.values(items).map(i => /** @type {any} */ (i));
		assert.ok(
			list.every(i => i.type === 'staticInfo'),
			'only info rows',
		);
		assert.deepEqual(Object.keys(items).slice(0, 2), ['thermostatId', 'serial']);
		assert.equal(items.thermostatId.data, '258188');
		assert.equal(items.serial.data, '1021410');
		assert.deepEqual(items.connection.data, { en: 'Relay', de: 'Relay' });
		assert.deepEqual(items.regulationMode.data, { en: 'Comfort', de: 'Komfort' });
		assert.equal(items.comfortEnd.data, '2026-12-04 21:30');
		assert.equal(items.setpoint.data, '24.0 °C');
		assert.equal(items.roomTemperature.data, '21.4 °C');
		assert.equal(items.heating.data, '✗');
		// points bold with colon, details small, dimmed, not bold
		assert.equal(items.setpoint.addColon, true);
		assert.equal(items.setpointManual.addColon, undefined);
		assert.deepEqual(items.setpointManual.styleLabel, { fontWeight: 'normal' });
		assert.equal(items.setpointManual.style.opacity, 0.7);
		// left out: no value, or not the current mode / no vacation
		assert.ok(!('floorTemperature' in items));
		assert.ok(!('boostEnd' in items));
		assert.ok(!('vacationBegin' in items));
	});

	describe('functions of the card', () => {
		const p = 'groups.101254.thermostats.258188';
		/**
		 * @param {Record<string, any>} states states by id relative to the namespace
		 * @returns {{dm: any, writes: any[]}} device manager with a fake adapter, and its writes
		 */
		const setup = states => {
			/** @type {any[]} */
			const writes = [];
			const fake = /** @type {any} */ ({
				...adapter,
				getStateAsync: async id => (id in states ? { val: states[id] } : null),
				setStateAsync: async (id, st) => {
					writes.push([id, st.val, st.ack]);
					// as the thermostat: the mode of an apply button is reported back
					const m = id.match(/\.apply\.(\w+)\.apply$/);
					const mode = m && { schedule: 1, comfort: 2, manual: 3, frostProtection: 6, boost: 8, eco: 9 }[m[1]];
					if (mode) {
						states[`${p}.regulationMode`] = mode;
					}
				},
				setTimeout: fn => setImmediate(fn),
			});
			return { dm: new SchlueterDeviceManagement(fake), writes };
		};
		/**
		 * @param {any} dm device manager
		 * @param {string} id action id
		 * @param {{confirm?: boolean, form?: Record<string, any>}} answers answers of the dialogs
		 * @returns {Promise<any[]>} what the dialogs showed
		 */
		const run = async (dm, id, answers) => {
			/** @type {any[]} */
			const shown = [];
			const context = {
				showMessage: async m => shown.push(['message', m]),
				showConfirmation: async m => (shown.push(['confirm', m]), answers.confirm === true),
				showForm: async (schema, opts) => {
					shown.push(['form', schema, opts]);
					return answers.form ? { ...opts.data, ...answers.form } : undefined;
				},
			};
			const action = dm.functions.list().find(a => a.id === id);
			const result = await action.handler('101254/258188', context);
			// a mode change reloads the cards, for the colour of the active mode
			const changed = shown.some(([kind]) => kind !== 'message') && (answers.confirm || answers.form);
			const modes = ['manual', 'comfort', 'boost', 'followSchedule', 'eco', 'frostProtection'];
			assert.deepEqual(result, { refresh: changed && modes.includes(id) ? 'devices' : 'none' }, id);
			return shown;
		};
		const online = { [`${p}.online`]: true };

		it('puts every function under its own icon', () => {
			const { dm } = setup({});
			const actions = dm.functions.list();
			assert.deepEqual(
				actions.map(a => a.id),
				['manual', 'comfort', 'boost', 'followSchedule', 'eco', 'frostProtection', 'vacation', 'schedule', 'rename', 'flash'],
			);
			for (const a of actions) {
				assert.match(a.icon, /^data:image\/svg\+xml;base64,/);
				assert.ok(a.description.de);
			}
		});

		it('shows the icon of the active mode in green', () => {
			const { dm } = setup({});
			const svg = a => Buffer.from(a.icon.split(',')[1], 'base64').toString();
			const actions = dm.functions.list({ mode: 2 });
			const comfort = actions.find(a => a.id === 'comfort');
			assert.match(svg(comfort), /#4caf50/);
			assert.equal(comfort.description.de, 'Komfort (aktiv)');
			for (const a of actions.filter(x => x.id !== 'comfort')) {
				assert.match(svg(a), /#2196f3/, a.id);
			}
			assert.match(svg(dm.functions.list({ mode: 9 }).find(a => a.id === 'eco')), /#4caf50/);
			assert.match(svg(dm.functions.list({ mode: 6 }).find(a => a.id === 'frostProtection')), /#4caf50/);
		});

		it('stores the values with ack, then presses apply without ack', async () => {
			const { dm, writes } = setup(online);
			const shown = await run(dm, 'comfort', { form: { setpoint: 40, durationMinutes: 90 } });
			assert.deepEqual(writes, [
				[`${p}.apply.comfort.setpoint`, 35, true],
				[`${p}.apply.comfort.durationMinutes`, 90, true],
				[`${p}.apply.comfort.apply`, true, false],
			]);
			const [, schema, opts] = shown[0];
			assert.equal(schema.items._bar.type, 'header');
			assert.deepEqual(opts.buttons[0].label, { en: 'Start', de: 'Start' });
		});

		it('starts a boost and holds a manual setpoint', async () => {
			const { dm, writes } = setup(online);
			await run(dm, 'boost', { form: { durationMinutes: 30 } });
			await run(dm, 'manual', { form: { setpoint: 22.3 } });
			assert.deepEqual(writes, [
				[`${p}.apply.boost.durationMinutes`, 30, true],
				[`${p}.apply.boost.apply`, true, false],
				[`${p}.apply.manual.setpoint`, 22.5, true],
				[`${p}.apply.manual.apply`, true, false],
			]);
		});

		it('switches to schedule, eco or frost protection only after a confirmation', async () => {
			const { dm, writes } = setup(online);
			await run(dm, 'eco', { confirm: false });
			await run(dm, 'frostProtection', { confirm: false });
			assert.deepEqual(writes, []);
			await run(dm, 'followSchedule', { confirm: true });
			await run(dm, 'eco', { confirm: true });
			await run(dm, 'frostProtection', { confirm: true });
			assert.deepEqual(writes, [
				[`${p}.apply.schedule.apply`, true, false],
				[`${p}.apply.eco.apply`, true, false],
				[`${p}.apply.frostProtection.apply`, true, false],
			]);
		});

		it('sets a vacation with valid days only', async () => {
			const { dm, writes } = setup({ ...online, [`${p}.vacation.begin`]: '2099-12-20' });
			const shown = await run(dm, 'vacation', { form: { enabled: true, end: 'soon' } });
			assert.equal(shown[0][2].data.begin, '2099-12-20');
			assert.deepEqual(writes, [
				[`${p}.apply.vacation.enabled`, true, true],
				[`${p}.apply.vacation.begin`, '2099-12-20', true],
				[`${p}.apply.vacation.apply`, true, false],
			]);
		});

		it('renames the thermostat, not to an empty or the same name', async () => {
			const { dm, writes } = setup({ ...online, [`${p}.info.thermostatName`]: 'Bad' });
			await run(dm, 'rename', { form: { value: '  ' } });
			await run(dm, 'rename', { form: { value: 'Bad' } });
			await run(dm, 'rename', { form: { value: 'Küche ' } });
			assert.deepEqual(writes, [
				[`${p}.apply.name.value`, 'Küche', true],
				[`${p}.apply.name.apply`, true, false],
			]);
		});

		it('shows the settings the cloud reports in the details', () => {
			const { dm } = setup({});
			const schema = v => dm._detailsSchema('258188', '1021410', v).items;
			const items = schema({
				'settings.sensorType': 3,
				'settings.openWindow': false,
				'settings.adaptiveMode': true,
			});
			assert.deepEqual(items.sensorType.data, { en: 'Floor', de: 'Boden' });
			assert.equal(items.openWindow.data, '✗');
			assert.equal(items.adaptiveMode.data, '✓');
			assert.equal(schema({ 'settings.sensorType': 7 }).sensorType.data, '7');
			assert.equal(schema({}).sensorType, undefined);
		});

		it('lets the display flash without a dialog', async () => {
			const { dm, writes } = setup(online);
			assert.deepEqual(await run(dm, 'flash', {}), []);
			assert.deepEqual(writes, [[`${p}.apply.flash.apply`, true, false]]);
		});

		it('sends nothing after cancel, or while offline and not connected locally', async () => {
			const { dm, writes } = setup(online);
			await run(dm, 'manual', {});
			assert.deepEqual(writes, []);
			const offline = setup({ [`${p}.online`]: false, [`${p}.info.connection`]: 'cloud' });
			const shown = await run(offline.dm, 'boost', { form: { durationMinutes: 30 } });
			assert.equal(shown[0][0], 'message');
			assert.deepEqual(offline.writes, []);
			const local = setup({ [`${p}.online`]: false, [`${p}.info.connection`]: 'local' });
			await run(local.dm, 'eco', { confirm: true });
			assert.deepEqual(local.writes, [[`${p}.apply.eco.apply`, true, false]]);
		});
	});

	describe('weekly schedule page', () => {
		/**
		 * @param {Record<string, any>} states states by id relative to the namespace
		 * @returns {{dm: any, written: Record<string, any>, applied: any[], messages: any[]}} device manager with a fake adapter
		 */
		const setup = states => {
			/** @type {Record<string, any>} */
			const written = {};
			/** @type {any[]} */
			const applied = [];
			const fake = /** @type {any} */ ({
				namespace: ns,
				config: { localMode: 'relay' },
				on() {},
				getObjectAsync: async () => ({ native: { serialNumber: '1021410' } }),
				getStateAsync: async id => (id in states ? { val: states[id] } : null),
				setStateAsync: async (id, st) => (written[id] = st.val),
				local: { apply: async (...args) => applied.push(args) && true },
			});
			return { dm: new SchlueterDeviceManagement(fake), written, applied, messages: [] };
		};
		const prefix = 'groups.101254.thermostats.258188';
		const program = () => {
			/** @type {Record<string, any>} */
			const states = {};
			for (let d = 1; d <= 7; d++) {
				for (let e = 0; e < 6; e++) {
					states[`${prefix}.apply.scheduleProgram.day${d}.event${e}.time`] = '05:00';
					states[`${prefix}.apply.scheduleProgram.day${d}.event${e}.temperature`] = 20;
					states[`${prefix}.apply.scheduleProgram.day${d}.event${e}.active`] = false;
				}
			}
			return states;
		};

		it('shows a tab per day and sends the changed events locally', async () => {
			const { dm, written, applied } = setup(program());
			/** @type {any[]} */
			const messages = [];
			/** @type {any} */
			let form = null;
			const context = {
				showMessage: async m => messages.push(m),
				showForm: async (schema, opts) => {
					form = { schema, opts };
					return { ...opts.data, d6e0temperature: 24, d6e0time: '06:30' };
				},
			};
			await dm._editSchedule('101254/258188', context);
			assert.equal(form.schema.type, 'tabs');
			assert.deepEqual(Object.keys(form.schema.items), ['day1', 'day2', 'day3', 'day4', 'day5', 'day6', 'day7']);
			assert.equal(form.schema.items.day1.label.de, 'Montag');
			assert.equal(Object.keys(form.schema.items.day7.items).length, 18);
			assert.deepEqual(written, {
				[`${prefix}.apply.scheduleProgram.day6.event0.time`]: '06:30',
				[`${prefix}.apply.scheduleProgram.day6.event0.temperature`]: 24,
			});
			assert.deepEqual(applied, [['scheduleProgram', '1021410', prefix]]);
			assert.match(messages[0].de, /erhalten/);
		});

		it('explains that editing needs local control', async () => {
			const { dm, applied } = setup({});
			/** @type {any[]} */
			const messages = [];
			await dm._editSchedule('101254/258188', {
				showMessage: async m => messages.push(m),
				showForm: async () => assert.fail('no form without local control'),
			});
			assert.match(messages[0].en, /local control/);
			assert.deepEqual(applied, []);
		});

		it('offers the page as a device action', async () => {
			const { dm } = setup(program());
			/** @type {any[]} */
			const added = [];
			dm.adapter.getDevicesAsync = async () => [
				{
					_id: `${ns}.${prefix}`,
					common: { name: 'Bad' },
					native: { groupId: '101254', thermostatId: '258188' },
				},
			];
			await dm.loadDevices({ setTotalDevices() {}, addDevice: d => added.push(d) });
			const schedule = added[0].actions.find(a => a.id === 'schedule');
			assert.equal(typeof schedule.handler, 'function');
		});
	});
});
