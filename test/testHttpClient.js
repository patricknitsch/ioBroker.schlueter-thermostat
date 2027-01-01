'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { createHttpClient, HttpError } = require('../lib/http-client');
const { OJClient } = require('../lib/oj-client');
const { createApplyRouter } = require('../lib/apply-handlers');

/**
 * Starts a loopback server that answers with the given handler.
 *
 * @param {(req: http.IncomingMessage, body: string, res: http.ServerResponse) => void} handler - request handler
 * @returns {Promise<{base: string, close: () => Promise<void>}>} server base URL and close function
 */
function startServer(handler) {
	return new Promise(resolve => {
		const server = http.createServer((req, res) => {
			let body = '';
			req.on('data', chunk => (body += chunk));
			req.on('end', () => handler(req, body, res));
		});
		server.listen(0, '127.0.0.1', () => {
			const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
			resolve({
				base: `http://127.0.0.1:${addr.port}`,
				close: () =>
					new Promise(done => {
						server.closeAllConnections();
						server.close(() => done());
					}),
			});
		});
	});
}

describe('http-client', () => {
	/** @type {{base: string, close: () => Promise<void>}} */
	let srv;
	/** @type {any[]} */
	let seen;

	beforeEach(async () => {
		seen = [];
		srv = await startServer((req, body, res) => {
			seen.push({ method: req.method, url: req.url, headers: req.headers, body });
			if (req.url?.startsWith('/json')) {
				res.setHeader('Content-Type', 'application/json');
				res.end(JSON.stringify({ ok: true }));
			} else if (req.url?.startsWith('/text')) {
				res.end('<html>hi</html>');
			} else if (req.url?.startsWith('/redirect')) {
				res.statusCode = 302;
				res.setHeader('Location', '/json');
				res.setHeader('Set-Cookie', ['a=1; Path=/', 'b=2; Path=/']);
				res.end();
			} else if (req.url?.startsWith('/slow')) {
				setTimeout(() => res.end('late'), 500);
			} else if (req.url?.startsWith('/status/')) {
				res.statusCode = Number(req.url.split('/')[2]);
				res.setHeader('Content-Type', 'application/json');
				res.end(JSON.stringify({ ErrorCode: 1 }));
			} else {
				res.statusCode = 404;
				res.end();
			}
		});
	});

	afterEach(async () => {
		await srv.close();
	});

	it('parses JSON and sends params, default headers and a JSON body', async () => {
		const client = createHttpClient({ headers: { 'X-Test': 'yes' } });
		const resp = await client.post(`${srv.base}/json`, { a: 1 }, { params: { sessionid: 'abc', skip: undefined } });
		assert.deepEqual(resp.data, { ok: true });
		assert.equal(resp.status, 200);
		assert.equal(seen[0].url, '/json?sessionid=abc');
		assert.equal(seen[0].headers['x-test'], 'yes');
		assert.equal(seen[0].headers['content-type'], 'application/json');
		assert.equal(seen[0].body, '{"a":1}');
	});

	it('returns non-JSON bodies as text', async () => {
		const resp = await createHttpClient().get(`${srv.base}/text`);
		assert.equal(resp.data, '<html>hi</html>');
	});

	it('follows redirects by default', async () => {
		const resp = await createHttpClient().get(`${srv.base}/redirect`);
		assert.deepEqual(resp.data, { ok: true });
	});

	it('returns redirects with location and cookies when maxRedirects is 0', async () => {
		const resp = await createHttpClient().get(`${srv.base}/redirect`, {
			maxRedirects: 0,
			validateStatus: () => true,
		});
		assert.equal(resp.status, 302);
		assert.equal(resp.headers.location, '/json');
		assert.deepEqual(resp.headers['set-cookie'], ['a=1; Path=/', 'b=2; Path=/']);
	});

	it('throws an axios-like error with response on error statuses', async () => {
		await assert.rejects(createHttpClient().get(`${srv.base}/status/403`), (/** @type {any} */ err) => {
			assert.ok(err instanceof HttpError);
			assert.equal(err.message, 'Request failed with status code 403');
			assert.equal(err.response?.status, 403);
			assert.deepEqual(err.response?.data, { ErrorCode: 1 });
			return true;
		});
	});

	it('reports timeouts with "timeout" in the message', async () => {
		await assert.rejects(createHttpClient({ timeout: 50 }).get(`${srv.base}/slow`), (/** @type {any} */ err) => {
			assert.equal(err.code, 'ETIMEDOUT');
			assert.match(err.message, /timeout of 50ms exceeded/);
			return true;
		});
	});

	it('names the network cause instead of "fetch failed"', async () => {
		const base = srv.base;
		await srv.close();
		srv = { base, close: async () => {} };
		await assert.rejects(createHttpClient().get(`${base}/json`), (/** @type {any} */ err) => {
			assert.equal(err.code, 'ECONNREFUSED');
			assert.match(err.message, /ECONNREFUSED/);
			assert.equal(err.response, undefined);
			return true;
		});
	});

	it('lets OJClient re-login once after a 401', async () => {
		let calls = 0;
		/** @type {typeof fetch} */
		const fakeFetch = async url => {
			const u = String(url);
			if (u.includes('SignIn')) {
				return new Response(JSON.stringify({ ErrorCode: 0, SessionId: `s${++calls}` }));
			}
			if (u.includes('sessionid=s1')) {
				return new Response('', { status: 401 });
			}
			return new Response(JSON.stringify({ ErrorCode: 0, Groups: [] }));
		};
		const log = { debug() {}, info() {}, warn() {}, error() {} };
		const client = new OJClient({ log, username: 'u', password: 'p', apiKey: 'k', customerId: 1 });
		client.http = createHttpClient({ fetch: fakeFetch });
		const data = await client.getGroupContents();
		assert.deepEqual(data, { ErrorCode: 0, Groups: [] });
		assert.equal(client.sessionId, 's2');
	});

	it('sends flash and frost protection through their apply buttons', async () => {
		/** @type {any[]} */
		const sent = [];
		let errorCode = 0;
		/** @type {typeof fetch} */
		const fakeFetch = async (url, init) => {
			if (String(url).includes('SignIn')) {
				return new Response(JSON.stringify({ ErrorCode: 0, SessionId: 's1' }));
			}
			sent.push([String(url), JSON.parse(String(init?.body))]);
			return new Response(JSON.stringify({ ErrorCode: errorCode }));
		};
		const log = { debug() {}, info() {}, warn() {}, error() {} };
		const client = new OJClient({ log, username: 'u', password: 'p', apiKey: 'k', customerId: 1 });
		client.http = createHttpClient({ fetch: fakeFetch });
		const apply = createApplyRouter({ client, log });
		await apply({ modeFolder: 'flash', serial: '1021410' });
		assert.match(sent[0][0], /\/api\/Thermostat\/FlashThermostat\?sessionid=s1$/);
		assert.deepEqual(sent[0][1], { APIKEY: 'k', CustomerId: 1, ThermostatID: '1021410', SecondFlash: 10 });
		await apply({ modeFolder: 'frostProtection', serial: '1021410', baseName: 'Bad' });
		assert.deepEqual(sent[1][1].SetThermostat, {
			SerialNumber: '1021410',
			ThermostatName: 'Bad',
			RegulationMode: 6,
		});
		errorCode = 1;
		await assert.rejects(apply({ modeFolder: 'flash', serial: '1021410' }), /FlashThermostat failed/);
	});
});
