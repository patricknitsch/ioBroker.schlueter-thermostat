'use strict';

const { expect } = require('chai');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

/**
 * Loads main.js with a minimal stand-in for @iobroker/adapter-core, so the messages can be tested
 * without a js-controller.
 */
function loadAdapter() {
	const corePath = require.resolve('@iobroker/adapter-core');
	const mainPath = require.resolve('../main');
	const saved = require.cache[corePath];
	class Adapter extends EventEmitter {
		constructor() {
			super();
			this.config = {};
			this.namespace = 'schlueter-thermostat.0';
			this.log = { debug() {}, info() {}, warn() {}, error() {} };
		}
		// bound by the constructor
		setObjectNotExistsAsync() {}
		setObject() {}
		getObjectAsync() {}
		setState() {}
		setStateAsync() {}
		setTimeout() {}
		clearTimeout() {}
	}
	require.cache[corePath] = /** @type {any} */ ({
		id: corePath,
		filename: corePath,
		loaded: true,
		exports: { Adapter },
	});
	delete require.cache[mainPath];
	try {
		return require('../main');
	} finally {
		delete require.cache[mainPath];
		if (saved) {
			require.cache[corePath] = saved;
		} else {
			delete require.cache[corePath];
		}
	}
}

describe('main – messages', () => {
	let adapter;
	let answers;

	/**
	 * @param {string} command message command
	 * @param {unknown} [message] message payload
	 * @returns {any} the answer sent back
	 */
	function ask(command, message = {}) {
		adapter.onMessage({ command, message, from: 'system.adapter.admin.0', callback: { id: 1 } });
		return answers.pop();
	}

	beforeEach(() => {
		adapter = /** @type {any} */ (loadAdapter()({}));
		answers = [];
		adapter.sendTo = (_to, _command, answer) => answers.push(answer);
	});

	it('answers an unknown command with an error and leaves dm:* to the Device Manager', () => {
		expect(ask('noSuchCommand')).to.deep.equal({ error: 'Unknown command: noSuchCommand' });
		const forwarded = [];
		adapter.deviceManagement = { handleAdapterMessage: obj => forwarded.push(obj.command) };
		expect(ask('dm:instanceInfo')).to.equal(undefined);
		expect(forwarded).to.deep.equal(['dm:instanceInfo']);
	});

	it('answers a Device Manager message exactly once', async () => {
		// as js-controller delivers it: to every 'message' listener of the adapter
		adapter.emit('message', { command: 'dm:instanceInfo', message: {}, from: 'admin', callback: { id: 1 } });
		await new Promise(resolve => setTimeout(resolve, 50));
		expect(answers).to.have.length(1);
		expect(answers[0]).to.have.property('apiVersion');
	});

	it('lists every command of onMessage in help', () => {
		const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
		const start = source.indexOf('\tonMessage(obj) {');
		const handler = source.slice(start, source.indexOf('\n\t}\n', start));
		const handled = [...handler.matchAll(/command === '([^']+)'/g)].map(m => m[1]);
		handled.push('getHealth', 'getStateUsages'); // compared through health.COMMAND / stateUsages.COMMAND
		const listed = ask('help').commands.map(c => c.command);
		expect(listed.sort()).to.deep.equal([...new Set(handled)].sort());
	});

	it('answers getHealth from what the adapter and the local gateway know', () => {
		expect(ask('getHealth', { lang: 'en' })).to.deep.equal([]);
		adapter._noteLoginError(new Error('OWD5 login failed: {"ErrorCode":1}'));
		adapter._noteLoginError(new Error('connect ETIMEDOUT'));
		adapter.config = { localUpstreamHost: '', localUpstreamIp: '' };
		adapter.local = { enabled: true, mode: 'relay', warnedNoConnection: true, staleDnsClients: new Map() };
		expect(ask('getHealth', { lang: 'en' }).map(f => f.check)).to.deep.equal([
			'loginRejected',
			'localNoUpstream',
			'localNoThermostat',
		]);
	});

	it('reports thermostats of a stale DNS record only while local control is off', () => {
		const staleDnsClients = new Map([['192.168.1.20', Date.now()]]);
		adapter.local = { enabled: false, mode: 'off', warnedNoConnection: false, staleDnsClients };
		expect(ask('getHealth').map(f => [f.check, f.subject])).to.deep.equal([['localStaleDns', '192.168.1.20']]);
		adapter.local = { enabled: true, mode: 'local', warnedNoConnection: false, staleDnsClients };
		expect(ask('getHealth')).to.deep.equal([]);
	});

	it('answers getStateUsages from the settings', () => {
		adapter.config = { notifyEnabled: true, notifyUseSynoChat: true, notifyInstanceSynoChat: 'synochat.0' };
		const answer = ask('getStateUsages', { lang: 'en' });
		expect(answer.version).to.equal(1);
		expect(answer.usages.map(u => u.id)).to.deep.equal(['synochat.0.#.message']);
	});
});

describe('main – live updates', () => {
	let adapter;
	/** @type {{fn: () => any, ms: number}[]} */
	let timers;
	let polls;

	beforeEach(() => {
		adapter = /** @type {any} */ (loadAdapter()({}));
		timers = [];
		polls = 0;
		adapter.setTimeout = (fn, ms) => timers.push({ fn, ms });
		adapter.pollOnce = async () => {
			polls++;
		};
		adapter.baseIntervalMs = adapter.currentIntervalMs = 60_000;
	});

	it('share one poll, then the regular interval starts anew', async () => {
		adapter._pollSoon();
		adapter._pollSoon();
		expect(timers).to.have.length(1);
		expect(timers[0].ms).to.equal(2000);
		await timers[0].fn();
		expect(polls).to.equal(1);
		expect(timers).to.have.length(2);
		expect(timers[1].ms).to.equal(60_000);
	});

	it('keep 10 s between two polls and wait for a running one', async () => {
		adapter.lastPollStart = Date.now();
		adapter._pollSoon();
		expect(timers[0].ms).to.be.within(9000, 10_000);
		adapter.pollInFlight = true;
		await timers[0].fn();
		expect(polls).to.equal(0);
		expect(timers).to.have.length(2);
	});

	it('are off by setting, in local-only mode and while stopping', () => {
		adapter.config.cloudPush = false;
		adapter._startPush();
		adapter.config.cloudPush = true;
		adapter.local = { mode: 'local' };
		adapter._startPush();
		expect(adapter.push).to.equal(null);
		adapter.unloading = true;
		adapter._pollSoon();
		expect(timers).to.have.length(0);
	});
});
