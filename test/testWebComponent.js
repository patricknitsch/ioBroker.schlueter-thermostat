'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getThermostatOptions } = require('../lib/web-components');

const ROOT = path.join(__dirname, '..');
const ADMIN = path.join(ROOT, 'admin');
const MANIFEST = 'webcomponents/thermostat-card.json';
const BASE = 'schlueter-thermostat.0.groups.101254.thermostats.258188';
const TAG = 'iob-schlueter-thermostat-card';
/** DOM of happy-dom, registered while the element tests run */
const dom = () => /** @type {any} */ (globalThis).document;

/** @param {string} file path below admin/ */
const readAdmin = file => fs.readFileSync(path.join(ADMIN, file), 'utf8');

describe('web component: manifest and bundle', () => {
	it('has a valid manifest whose files exist', async () => {
		const { checkManifest } = await import('@iobroker/web-components');
		const manifest = JSON.parse(readAdmin(MANIFEST));
		assert.equal(checkManifest(manifest), null);
		assert.equal(manifest.tag, TAG);
		assert.ok(fs.existsSync(path.join(ADMIN, 'webcomponents', manifest.module)));
		assert.ok(fs.existsSync(path.join(ADMIN, 'webcomponents', manifest.icon)));
	});

	it('is listed in io-package.json as a plain manifest path, which every host reads', async () => {
		// devices 4.4 skips entries in the object short form, so the list holds plain paths only
		const { getWebComponentSources } = await import('@iobroker/web-components');
		const io = JSON.parse(fs.readFileSync(path.join(ROOT, 'io-package.json'), 'utf8'));
		const list = io.common.webComponents;
		assert.deepEqual(list, [MANIFEST]);
		const sources = getWebComponentSources(
			[{ _id: 'system.adapter.schlueter-thermostat.0', common: { webComponents: list } }],
			'http://localhost:8081/',
		);
		assert.equal(sources.length, 1);
		assert.match(sources[0].url, /\/adapter\/schlueter-thermostat\/webcomponents\/thermostat-card\.json$/);
	});

	it('ships a bundle that is built from the current source (run `npm run build`)', async () => {
		const { build } = await import('esbuild');
		const result = await build({
			entryPoints: [path.join(ROOT, 'src-webcomponents/thermostat-card.js')],
			bundle: true,
			format: 'esm',
			target: 'es2022',
			minify: true,
			legalComments: 'none',
			write: false,
			logLevel: 'silent',
		});
		assert.equal(result.outputFiles[0].text, readAdmin('webcomponents/thermostat-card.js'));
	});
});

describe('web component: thermostat list (getThermostats)', () => {
	it('lists the thermostat devices with their group, sorted', async () => {
		const adapter = {
			namespace: 'schlueter-thermostat.0',
			getDevicesAsync: async () => [
				{ _id: `${BASE}`, common: { name: 'Bathroom' } },
				{ _id: 'schlueter-thermostat.0.groups.101254.thermostats.1', common: { name: { en: 'Kitchen' } } },
				{ _id: 'schlueter-thermostat.0.something.else', common: { name: 'Other' } },
			],
			getObjectAsync: async id =>
				id === 'schlueter-thermostat.0.groups.101254' ? { common: { name: 'Ground floor' } } : null,
		};
		const options = await getThermostatOptions(/** @type {any} */ (adapter));
		assert.deepEqual(options, [
			{ value: BASE, label: 'Bathroom (Ground floor)' },
			{ value: 'schlueter-thermostat.0.groups.101254.thermostats.1', label: 'Kitchen (Ground floor)' },
		]);
	});
});

describe('web component: element', function () {
	this.timeout(10000);
	/** @type {any} */
	let GlobalRegistrator;

	before(async () => {
		({ GlobalRegistrator } = await import('@happy-dom/global-registrator'));
		GlobalRegistrator.register({ url: 'http://localhost:8081/adapter/schlueter-thermostat/webcomponents/' });
		// browser code: not part of the Node type check (see tsconfig.webcomponents.json)
		const source = '../src-webcomponents/thermostat-card.js';
		await import(source);
	});

	after(async () => {
		await GlobalRegistrator.unregister();
	});

	/** Socket of a host with the states of one thermostat; records the writes */
	function mockSocket(values, objects = {}) {
		const writes = [];
		const states = Object.fromEntries(Object.entries(values).map(([k, val]) => [`${BASE}.${k}`, { val }]));
		return {
			writes,
			systemLang: 'de',
			subscribeState: async (ids, cb) => ids.forEach(id => cb(id, states[id] || null)),
			unsubscribeState: () => {},
			getState: async id => states[id] || null,
			getObject: async id => objects[id] || null,
			subscribeObject: async () => {},
			unsubscribeObject: async () => {},
			getObjectViewSystem: async () => ({ [BASE]: { _id: BASE } }),
			setState: async (id, val) => {
				writes.push([id.slice(BASE.length + 1), val]);
			},
		};
	}

	/** @returns {Promise<void>} after the element drew */
	const tick = () => new Promise(resolve => setTimeout(resolve, 10));

	/**
	 * Dialogs of a host that fill in the fields of the dialog of a function and press its button
	 *
	 * @param {Record<string, unknown> | null} values field values to set; null: cancel
	 * @param {any[]} [requests] receives the requests
	 */
	function answer(values, requests = []) {
		return {
			open: r =>
				new Promise(resolve => {
					requests.push(r);
					r.element.addEventListener('iob-dialog-close', e => resolve(e.detail));
					const root = r.element.shadowRoot;
					if (values === null) {
						root.querySelector('[data-close]').click();
						return;
					}
					for (const [name, value] of Object.entries(values)) {
						for (const input of root.querySelectorAll(`[name="${name}"]`)) {
							if (input.type === 'checkbox') {
								input.checked = value === true;
							} else {
								input.value = String(value);
							}
						}
					}
					root.querySelector('form').dispatchEvent(
						new globalThis.window.Event('submit', { cancelable: true }),
					);
				}),
		};
	}

	/**
	 * @param {any} socket mock socket
	 * @param {Record<string, string>} [settings] settings of the host
	 */
	async function mount(socket, settings = { thermostat: BASE }) {
		const el = /** @type {any} */ (dom().createElement(TAG));
		el.socket = socket;
		el.settings = settings;
		dom().body.appendChild(el);
		await tick();
		await tick();
		return el;
	}

	/**
	 * Click an icon of the functions and wait for its dialog and writes
	 *
	 * @param {any} el element
	 * @param {string} action data-action of the icon
	 */
	async function press(el, action) {
		el.shadowRoot.querySelector(`[data-action="${action}"]`).click();
		for (let i = 0; i < 5; i++) {
			await tick();
		}
	}

	const sample = {
		online: true,
		heating: true,
		thermostatName: 'Bad',
		connection: 'relay',
		'temperature.room': 21.44,
		'temperature.floor': 24.6,
		'setpoint.active': 23,
		regulationMode: 9,
		'setpoint.manual': 21,
		'setpoint.comfort': 24,
	};

	it('shows name, status, the big value and the other values', async () => {
		const el = await mount(mockSocket(sample));
		const root = el.shadowRoot;
		assert.equal(root.querySelector('.name').textContent, 'Bad');
		assert.equal(root.querySelector('.sub').textContent, 'Eco · 23,0°');
		assert.equal(root.querySelector('.main').textContent, '21,4°C');
		assert.ok(root.querySelector('.card').classList.contains('on'));
		const text = [...root.querySelectorAll('.value')].map(v => v.textContent).join('|');
		assert.match(text, /Raum21,4 °C/);
		assert.match(text, /Boden24,6 °C/);
		assert.match(text, /Sollwert23,0 °C/);
		assert.match(text, /ModusEco/);
		assert.match(root.querySelector('.status').innerHTML, /Relay/);
		el.remove();
	});

	it('shows the numbers of thermostat and group in the tooltip of the name', async () => {
		const el = await mount(mockSocket(sample));
		const root = el.shadowRoot;
		// without objects: from the object id
		assert.match(root.querySelector('.name').title, /Thermostat: 258188\nGruppe: 101254/);
		el.remove();
	});

	it('takes group name and serial number from the objects', async () => {
		const objects = {
			[BASE]: {
				common: { name: 'Bad' },
				native: { thermostatId: 258188, groupId: 101254, serialNumber: '1234567' },
			},
			'schlueter-thermostat.0.groups.101254': { common: { name: 'Erdgeschoss' } },
		};
		const el = await mount(mockSocket(sample, objects));
		const root = el.shadowRoot;
		assert.match(root.querySelector('.name').title, /Gruppe: Erdgeschoss \(101254\)/);
		assert.match(root.querySelector('.name').title, /Seriennummer: 1234567/);
		el.remove();
	});

	it('puts every function under its own icon and highlights the active mode', async () => {
		const el = await mount(mockSocket(sample));
		const actions = [...el.shadowRoot.querySelectorAll('.action')];
		assert.deepEqual(
			actions.map(a => a.dataset.action),
			['manual', 'comfort', 'boost', 'schedule', 'eco', 'frostProtection', 'vacation', 'weekly', 'name'],
		);
		const active = actions.filter(a => a.classList.contains('active'));
		assert.deepEqual(
			active.map(a => a.dataset.action),
			['eco'],
		);
		assert.equal(active[0].title, 'Eco (aktiv)');
		el.remove();
	});

	it('marks frost protection as active, and switches to it only after a confirmation', async () => {
		const el = await mount(mockSocket({ ...sample, regulationMode: 6 }));
		assert.equal(el.shadowRoot.querySelector('.action.active').dataset.action, 'frostProtection');
		assert.match(el.shadowRoot.querySelector('.values').textContent, /Frostschutz/);
		el.remove();

		const socket = mockSocket(sample);
		const other = await mount(socket);
		other.dialogs = answer(null);
		await press(other, 'frostProtection');
		assert.deepEqual(socket.writes, []);
		other.dialogs = answer({});
		await press(other, 'frostProtection');
		assert.equal(socket.writes.length, 1);
		assert.equal(socket.writes[0][0], 'apply.frostProtection.apply');
		other.remove();
	});

	it('switches to schedule or eco only after a confirmation', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		el.dialogs = answer(null);
		await press(el, 'schedule');
		assert.deepEqual(socket.writes, []);
		el.dialogs = answer({});
		await press(el, 'schedule');
		assert.deepEqual(socket.writes, [['apply.schedule.apply', true]]);
		el.remove();
	});

	it('stores the values of a dialog before pressing apply', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		const requests = [];
		el.dialogs = answer({ setpoint: 25.5, durationMinutes: 90 }, requests);
		await press(el, 'comfort');
		assert.equal(requests[0].title.de, 'Komfort');
		// the dialog starts with the current comfort setpoint
		const options = [...requests[0].element.shadowRoot.querySelectorAll('select[name="setpoint"] option')];
		assert.deepEqual(
			options.filter(o => o.hasAttribute('selected')).map(o => o.getAttribute('value')),
			['24'],
		);
		assert.equal(options[0].getAttribute('value'), '12');
		assert.equal(options.at(-1).getAttribute('value'), '35');
		assert.deepEqual(socket.writes, [
			['apply.comfort.setpoint', 25.5],
			['apply.comfort.durationMinutes', 90],
			['apply.comfort.apply', true],
		]);
		el.remove();
	});

	it('holds a manual setpoint and starts a boost', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		el.dialogs = answer({ setpoint: 35 });
		await press(el, 'manual');
		el.dialogs = answer({ durationMinutes: 30 });
		await press(el, 'boost');
		assert.deepEqual(socket.writes, [
			['apply.manual.setpoint', 35],
			['apply.manual.apply', true],
			['apply.boost.durationMinutes', 30],
			['apply.boost.apply', true],
		]);
		el.remove();
	});

	it('sets a vacation with valid days only', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		el.dialogs = answer({ enabled: true, begin: '2026-12-20', end: 'x' });
		await press(el, 'vacation');
		assert.deepEqual(socket.writes, [
			['apply.vacation.enabled', true],
			['apply.vacation.begin', '2026-12-20'],
			['apply.vacation.apply', true],
		]);
		el.remove();
	});

	it('renames the thermostat, not to an empty or the same name', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		el.dialogs = answer({ value: '  ' });
		await press(el, 'name');
		el.dialogs = answer({ value: 'Bad' });
		await press(el, 'name');
		el.dialogs = answer({ value: ' Bad oben ' });
		await press(el, 'name');
		assert.deepEqual(socket.writes, [
			['apply.name.value', 'Bad oben'],
			['apply.name.apply', true],
		]);
		el.remove();
	});

	it('sends nothing when the dialog is cancelled', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		el.dialogs = answer(null);
		await press(el, 'comfort');
		assert.deepEqual(socket.writes, []);
		el.remove();
	});

	it('disables the functions of a thermostat that is offline in the cloud', async () => {
		const socket = mockSocket({ ...sample, online: false, connection: 'cloud' });
		const el = await mount(socket);
		const root = el.shadowRoot;
		assert.ok(root.querySelector('.card').classList.contains('offline'));
		for (const button of root.querySelectorAll('.action')) {
			assert.ok(button.disabled);
		}
		// the info stays available
		assert.ok(!root.querySelector('[data-info]').disabled);
		el.remove();
	});

	it('writes nothing in edit mode', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		el.editMode = true;
		await tick();
		el.dialogs = answer({});
		await press(el, 'schedule');
		assert.deepEqual(socket.writes, []);
		el.remove();
	});

	it('takes the first thermostat of the instance without a setting', async () => {
		const el = await mount(mockSocket(sample), { instance: 'schlueter-thermostat.0' });
		await tick();
		assert.equal(el.shadowRoot.querySelector('.name').textContent, 'Bad');
		el.remove();
	});

	it('shows the details in the info dialog: points bold, details dimmed', async () => {
		const socket = mockSocket({
			...sample,
			regulationMode: 2,
			'endTime.comfort': '2026-12-04T18:30:00',
			'vacation.enabled': false,
			'vacation.begin': '2026-12-20',
			'energy.value0': 1.234,
		});
		const el = await mount(socket);
		/** @type {any} */
		let request;
		el.dialogs = { open: async r => ((request = r), null) };
		el.shadowRoot.querySelector('[data-info]').click();
		await tick();
		await tick();
		const root = request.element.shadowRoot;
		const text = root.textContent;
		assert.match(text, /Regelmodus:\s*Komfort/);
		assert.match(text, /Komfort bis:\s*2026-12-04 18:30/);
		assert.match(text, /Energie \(Cloud\):\s*1,23 kWh/);
		assert.equal(root.querySelector('.row b').textContent, 'Thermostat:');
		assert.match(root.querySelector('.row.sub').textContent, /Komfort bis/);
		// a point and its details stay together in one block of the columns
		const mode = [...root.querySelectorAll('.block')].find(b => /Regelmodus/.test(b.textContent));
		assert.equal(mode.querySelectorAll('.row').length, 2);
		assert.equal(request.width, 560);
		// no vacation days while the vacation is off, no rows without a value
		assert.doesNotMatch(text, /Beginn/);
		assert.doesNotMatch(text, /Boost bis/);
		assert.deepEqual(socket.writes, []);
		el.remove();
	});

	/** @returns {Record<string, unknown>} a WD5 week in the states, editable */
	function week() {
		/** @type {Record<string, unknown>} */
		const values = {};
		for (let d = 1; d <= 7; d++) {
			for (let e = 0; e < 6; e++) {
				for (const prefix of ['schedule', 'apply.scheduleProgram']) {
					values[`${prefix}.day${d}.event${e}.time`] = `0${e + 5}:00`;
					values[`${prefix}.day${d}.event${e}.temperature`] = 21;
					values[`${prefix}.day${d}.event${e}.active`] = e < 2;
				}
			}
		}
		return values;
	}

	it('edits the weekly schedule day by day and sends the changed events locally', async () => {
		const socket = mockSocket({ ...sample, ...week() });
		const el = await mount(socket);
		/** @type {any} */
		let request;
		el.dialogs = {
			open: r =>
				new Promise(resolve => {
					request = r;
					r.element.addEventListener('iob-dialog-close', e => resolve(e.detail));
				}),
		};
		el.shadowRoot.querySelector('[data-action="weekly"]').click();
		for (let i = 0; i < 5; i++) {
			await tick();
		}
		const root = request.element.shadowRoot;
		assert.equal(root.querySelectorAll('.day').length, 7);
		// Wednesday, event 1
		root.querySelector('[data-day="3"]').click();
		const input = root.querySelector('select[data-k="3.1.temperature"]');
		// no number field: focusing one made the iOS app reload the page
		assert.equal(root.querySelector('input[type="number"]'), null);
		input.value = '23.5';
		input.dispatchEvent(new globalThis.window.Event('input', { bubbles: true }));
		assert.ok(root.querySelector('[data-day="3"]').classList.contains('dirty') === false);
		root.querySelector('[data-day="1"]').click();
		assert.ok(root.querySelector('[data-day="3"]').classList.contains('dirty'));
		root.querySelector('[data-send]').click();
		await tick();
		await tick();
		assert.deepEqual(socket.writes, [
			['apply.scheduleProgram.day3.event1.temperature', 23.5],
			['apply.scheduleProgram.apply', true],
		]);
		el.remove();
	});

	it('refuses an invalid time in the weekly schedule', async () => {
		const socket = mockSocket({ ...sample, ...week() });
		const el = await mount(socket);
		/** @type {any} */
		let request;
		el.dialogs = { open: r => ((request = r), new Promise(() => {})) };
		el.shadowRoot.querySelector('[data-action="weekly"]').click();
		for (let i = 0; i < 5; i++) {
			await tick();
		}
		const root = request.element.shadowRoot;
		const input = root.querySelector('input[data-k="1.0.time"]');
		input.type = 'text';
		input.value = '25:00';
		input.dispatchEvent(new globalThis.window.Event('input', { bubbles: true }));
		root.querySelector('[data-send]').click();
		assert.match(root.querySelector('.error').textContent, /Ungültige Uhrzeit/);
		assert.deepEqual(socket.writes, []);
		el.remove();
	});

	it('shows the weekly schedule read-only without local control', async () => {
		const values = week();
		for (const k of Object.keys(values)) {
			if (k.startsWith('apply.')) {
				delete values[k];
			}
		}
		const socket = mockSocket({ ...sample, connection: 'cloud', ...values });
		const el = await mount(socket);
		/** @type {any} */
		let request;
		el.dialogs = { open: r => ((request = r), Promise.resolve(null)) };
		await press(el, 'weekly');
		const root = request.element.shadowRoot;
		assert.match(root.querySelector('.hint').textContent, /lokaler Steuerung/);
		assert.ok(root.querySelector('input[data-k="1.0.time"]').disabled);
		assert.equal(root.querySelector('[data-send]'), null);
		assert.deepEqual(socket.writes, []);
		el.remove();
	});

	/**
	 * @param {any} socket mock socket, gets a history
	 * @param {(id: string) => {ts: number, val: unknown}[]} points recorded values of a state
	 * @returns {any[]} receives id and options of the requests
	 */
	function withHistory(socket, points) {
		/** @type {any[]} */
		const requests = [];
		const { getObject } = socket;
		socket.getObject = async id =>
			id === 'system.config' ? { common: { defaultHistory: 'recorder.0' } } : getObject(id);
		socket.getHistory = async (id, options) => {
			requests.push([id, options]);
			return points(id);
		};
		return requests;
	}

	it('draws the history of the big value and asks only once for it', async () => {
		const socket = mockSocket(sample);
		const now = Date.now();
		const requests = withHistory(socket, () => [
			{ ts: now - 2700000, val: 20 },
			{ ts: now - 1800000, val: null },
			{ ts: now - 60000, val: 22.5 },
		]);
		const el = await mount(socket);
		el.render();
		await tick();
		assert.equal(requests.length, 1);
		assert.equal(requests[0][0], `${BASE}.temperature.room`);
		assert.equal(requests[0][1].instance, 'recorder.0');
		assert.ok(el.shadowRoot.querySelector('.spark .line'));
		assert.match(el.shadowRoot.querySelector('.minmax').textContent, /▲ 22,5▼ 20/);
		assert.equal(el.shadowRoot.querySelector('.trend').textContent, '↗');
		el.remove();
	});

	it('shows no history when it is switched off, not recorded or missing in the host', async () => {
		const off = mockSocket(sample);
		const requests = withHistory(off, () => []);
		const el = await mount(off, { thermostat: BASE, chartHours: '0' });
		assert.equal(requests.length, 0);
		el.settings = { thermostat: BASE, chartHours: '24' };
		await tick();
		await tick();
		assert.equal(requests.length, 1);
		assert.equal(el.shadowRoot.querySelector('.spark'), null);
		assert.ok(el.shadowRoot.querySelector('.nochart'));
		el.remove();
	});

	it('opens the details with a click on the tile; a value there shows its history', async () => {
		const socket = mockSocket(sample);
		const now = Date.now();
		const requests = withHistory(socket, () => [
			{ ts: now - 7200000, val: 20 },
			{ ts: now - 60000, val: 22 },
		]);
		const el = await mount(socket);
		/** @type {any} */
		let request;
		el.dialogs = { open: r => ((request = r), new Promise(() => {})) };
		el.shadowRoot.querySelector('.name').click();
		await tick();
		await tick();
		const root = request.element.shadowRoot;
		assert.ok(root.querySelector('.plot'));
		const row = root.querySelector('button.r:not(.sel)');
		row.click();
		await tick();
		assert.equal(requests.at(-1)[0], row.dataset.history);
		root.querySelector('[data-hours="168"]').click();
		await tick();
		const { start, end } = requests.at(-1)[1];
		assert.equal(end - start, 168 * 3600000);
		assert.deepEqual(socket.writes, []);
		el.remove();
	});

	it('holds the setpoint of the dial only after it is confirmed', async () => {
		const socket = mockSocket(sample);
		const el = await mount(socket);
		/** @type {any} */
		let request;
		el.dialogs = { open: r => ((request = r), new Promise(() => {})) };
		el.shadowRoot.querySelector('[data-info]').click();
		await tick();
		await tick();
		const root = request.element.shadowRoot;
		root.querySelector('[data-step="1"]').click();
		root.querySelector('[data-step="1"]').click();
		await tick();
		assert.deepEqual(socket.writes, []);
		root.querySelector('[data-hold]').click();
		await tick();
		assert.deepEqual(socket.writes, [
			['apply.manual.setpoint', 24],
			['apply.manual.apply', true],
		]);
		el.remove();
	});
});
