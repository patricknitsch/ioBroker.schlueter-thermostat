'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { CloudPush, applyPushMessage } = require('../lib/cloud-push');
const { OJClient } = require('../lib/oj-client');

const LOG = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * @param {() => boolean} condition condition to wait for
 */
async function until(condition) {
	for (let i = 0; i < 200 && !condition(); i++) {
		await new Promise(r => setTimeout(r, 10));
	}
	assert.ok(condition(), 'condition not reached');
}

describe('cloud push: connection', () => {
	/** @type {http.Server} */
	let server;
	/** @type {InstanceType<typeof CloudPush>} */
	let push;
	/** @type {{path: string, query: URLSearchParams, body: string, type: string}[]} */
	let requests;
	/** @type {http.ServerResponse[]} */
	let streams;
	/** @type {any[]} */
	let messages;
	/** @type {number[]} */
	let delays;
	/** @type {string[]} */
	let logs;
	let reconnected = 0;
	let logins = 0;
	/** @type {any} */
	let client;
	let answer = 'got it';

	beforeEach(async () => {
		requests = [];
		streams = [];
		messages = [];
		delays = [];
		logs = [];
		reconnected = 0;
		logins = 0;
		answer = 'got it';
		server = http.createServer((req, res) => {
			let body = '';
			req.on('data', c => (body += c));
			req.on('end', () => {
				const url = new URL(String(req.url), 'http://x');
				requests.push({
					path: url.pathname,
					query: url.searchParams,
					body,
					type: String(req.headers['content-type']),
				});
				if (url.pathname.endsWith('/SignIn')) {
					logins++;
					res.end(JSON.stringify({ ErrorCode: 0, SessionId: `secret-${logins}` }));
				} else if (url.pathname.endsWith('/negotiate')) {
					res.end(JSON.stringify({ ConnectionToken: 'a+b/c=', ConnectionId: 'id', KeepAliveTimeout: 20 }));
				} else if (url.pathname.endsWith('/connect')) {
					streams.push(res);
					res.writeHead(200, { 'content-type': 'text/event-stream' });
					res.write('data: initialized\n\n');
				} else {
					res.end('');
					streams[streams.length - 1].write(`data: ${JSON.stringify({ M: [JSON.stringify(answer)] })}\n\n`);
				}
			});
		});
		await /** @type {Promise<void>} */ (new Promise(r => server.listen(0, '127.0.0.1', () => r())));
		const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
		client = new OJClient({
			log: LOG,
			baseUrlOwd5: `http://127.0.0.1:${port}`,
			username: 'u',
			password: 'p',
			apiKey: 'k',
			customerId: 3,
		});
		const note = text => logs.push(text);
		push = new CloudPush({
			client,
			log: { debug: note, info: note, warn: note, error: note },
			setTimeout: (fn, ms) => {
				// Reconnects at once, the idle timeouts (20 s, 40 s) as they are.
				if (ms === 20_000 || ms === 40_000) {
					return setTimeout(fn, ms);
				}
				delays.push(ms);
				return setTimeout(fn, 1);
			},
			clearTimeout: handle => clearTimeout(handle),
			onMessage: m => messages.push(m),
			onReconnected: () => reconnected++,
		});
	});

	afterEach(async () => {
		push.stop();
		server.closeAllConnections();
		await /** @type {Promise<void>} */ (new Promise(r => server.close(() => r())));
	});

	it('registers the session and passes on pushed messages, also when split', async () => {
		push.start();
		await until(() => push.connected);
		const send = requests.find(r => r.path === '/ocd5notification/send');
		assert.equal(send?.body, 'data=secret-1');
		assert.match(String(send?.type), /^application\/x-www-form-urlencoded/);
		assert.equal(send?.query.get('connectionToken'), 'a+b/c=');
		const frame = `data: ${JSON.stringify({ M: [{ Groups: [{ GroupName: 'Küche' }] }] })}\n\n`;
		const bytes = Buffer.from(frame);
		const cut = bytes.indexOf(0xc3) + 1; // within the "ü"
		streams[0].write(bytes.subarray(0, cut));
		await new Promise(r => setTimeout(r, 30));
		streams[0].write(bytes.subarray(cut));
		streams[0].write('data: {}\n\n');
		await until(() => messages.length === 1);
		assert.deepEqual(messages[0], { Groups: [{ GroupName: 'Küche' }] });
		assert.ok(!logs.some(l => l.includes('secret')), 'the session id is not logged');
	});

	it('connects again after an interruption and tells so', async () => {
		push.start();
		await until(() => push.connected);
		assert.equal(reconnected, 0);
		streams[0].end();
		await until(() => reconnected === 1);
		assert.equal(delays[0], 5000);
	});

	it('logs in again and backs off when the session is rejected', async () => {
		answer = 'No Way';
		push.start();
		await until(() => delays.length >= 2);
		assert.deepEqual(delays.slice(0, 2), [5000, 10_000]);
		assert.ok(logins >= 2);
		assert.equal(push.connected, false);
	});

	it('registers a new session of the client', async () => {
		push.start();
		await until(() => push.connected);
		client.sessionId = 'secret-new';
		streams[0].write('data: {}\n\n');
		await until(() => requests.some(r => r.body === 'data=secret-new'));
	});

	it('stops for good', async () => {
		push.start();
		await until(() => push.connected);
		push.stop();
		await new Promise(r => setTimeout(r, 50));
		assert.deepEqual(delays, []);
		assert.equal(streams.length, 1);
	});
});

describe('cloud push: messages', () => {
	const setup = (local = /** @type {string[]} */ ([])) => {
		/** @type {Record<string, any>} */
		const states = {};
		const adapter = {
			local: { isConnected: s => local.includes(s) },
			thermostatSerial: { 2: '1021410' },
			thermostatGroup: { 2: '1' },
			lastOnline: { 2: true },
			safeSetState: (id, st) => (states[id] = st.val),
		};
		return { adapter, states };
	};
	const DEV = 'groups.1.thermostats.2';
	const values = { SerialNumber: '1021410', Online: true, Heating: true, RoomTemperature: 1973, FloorTemperature: 3301 };

	it('writes measured values without a poll', () => {
		const { adapter, states } = setup();
		assert.equal(applyPushMessage(adapter, { ThermostatRealTimes: [values] }), false);
		assert.deepEqual(states, {
			[`${DEV}.temperature.room`]: 19.73,
			[`${DEV}.temperature.floor`]: 33.01,
			[`${DEV}.heating`]: true,
		});
	});

	it('keeps the last value of what a message leaves out', () => {
		const { adapter, states } = setup();
		applyPushMessage(adapter, { ThermostatRealTimes: [{ SerialNumber: '1021410', RoomTemperature: 2000 }] });
		assert.deepEqual(states, { [`${DEV}.temperature.room`]: 20 });
	});

	it('polls for a change of online, thermostats and groups', () => {
		const { adapter } = setup();
		assert.equal(applyPushMessage(adapter, { ThermostatRealTimes: [{ ...values, Online: false }] }), true);
		assert.equal(applyPushMessage(adapter, { Thermostats: [{ SerialNumber: '1021410', Action: 2 }] }), true);
		assert.equal(applyPushMessage(adapter, { Groups: [{}] }), true);
		assert.equal(applyPushMessage(adapter, { Groups: [], Thermostats: null }), false);
	});

	it('leaves a locally connected thermostat alone, except when it is added or removed', () => {
		const { adapter, states } = setup(['1021410']);
		const message = {
			ThermostatRealTimes: [{ ...values, Online: false }],
			Thermostats: [{ SerialNumber: '1021410', Action: 2 }],
			Groups: [{}],
		};
		assert.equal(applyPushMessage(adapter, message), false);
		assert.deepEqual(states, {});
		assert.equal(applyPushMessage(adapter, { Thermostats: [{ SerialNumber: '1021410', Action: 3 }] }), true);
	});
});
