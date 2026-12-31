'use strict';

// ============================================================================
// Live updates of the OJ cloud (WD5)
//
// The apps get their updates from a notification hub (classic SignalR, protocol
// 1.3) as server-sent events: negotiate, connect, then send the session id. The
// hub answers "got it" or "No Way" and from then on pushes JSON objects with
// `Thermostats`, `Groups` and `ThermostatRealTimes`.
//
// Polling stays as it is: without the hub nothing is lost, changes only show up
// at the next poll.
// ============================================================================

const { safeId, numToC } = require('./util');

const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 60 * 60_000;
/** A connection that lasted this long worked: the next attempt follows soon. */
const STABLE_MS = 60_000;
const DEFAULT_KEEP_ALIVE_SEC = 20;
const CONNECT_TIMEOUT_MS = 20_000;
/** `Action` of a pushed thermostat that was updated (others: added, removed). */
const ACTION_UPDATE = 2;

const SESSION_ACCEPTED = 'got it';
const SESSION_REJECTED = 'No Way';

/**
 * @typedef {object} PushOptions
 * @property {any} client OJClient
 * @property {any} log logger
 * @property {(fn: () => void, ms: number) => any} setTimeout timer of the adapter
 * @property {(handle: any) => void} clearTimeout timer of the adapter
 * @property {(message: Record<string, any>) => void} onMessage a pushed message
 * @property {() => void} onReconnected connected again after an interruption: updates may have been missed
 */

class CloudPush {
	/**
	 * @param {PushOptions} opts options
	 */
	constructor(opts) {
		this.opts = opts;
		this.log = opts.log;
		this.stopped = true;
		this.connected = false;
		this.delayMs = RECONNECT_MIN_MS;
		this.retryTimer = null;
		this.idleTimer = null;
		/** @type {AbortController|null} */
		this.abort = null;
		this.wasConnected = false;
	}

	/** Connect in the background and stay connected. */
	start() {
		if (this.stopped) {
			this.stopped = false;
			this._run();
		}
	}

	/** Close the connection and stop every timer. */
	stop() {
		this.stopped = true;
		this.connected = false;
		this.opts.clearTimeout(this.retryTimer);
		this.retryTimer = null;
		this._clearIdle();
		this.abort?.abort();
	}

	async _run() {
		const abort = new AbortController();
		this.abort = abort;
		const started = Date.now();
		let reason = 'closed by the cloud';
		let sessionChanged = false;
		try {
			sessionChanged = await this._listen(abort);
		} catch (e) {
			reason = /** @type {Error} */ (e)?.message || String(e);
		} finally {
			this._clearIdle();
			abort.abort();
		}
		if (this.stopped) {
			return;
		}
		if (sessionChanged || (this.connected && Date.now() - started >= STABLE_MS)) {
			this.delayMs = RECONNECT_MIN_MS;
		}
		this.connected = false;
		this.log.debug(
			sessionChanged
				? 'Live updates: new cloud session, connecting again'
				: `Live updates: not connected (${reason}), next attempt in ${Math.round(this.delayMs / 1000)}s`,
		);
		this.retryTimer = this.opts.setTimeout(() => this._run(), this.delayMs);
		this.delayMs = Math.min(this.delayMs * 2, RECONNECT_MAX_MS);
	}

	/**
	 * One connection to the hub.
	 *
	 * @param {AbortController} abort ends the connection
	 * @returns {Promise<boolean>} ended because the cloud session changed
	 */
	async _listen(abort) {
		const client = this.opts.client;
		const hub = await client.pushNegotiate();
		const session = client.sessionId;
		if (this.stopped) {
			return false;
		}
		this._armIdle(abort, CONNECT_TIMEOUT_MS);
		const stream = await client.pushConnect(hub, abort.signal);
		const idleMs = (Number(hub.KeepAliveTimeout) || DEFAULT_KEEP_ALIVE_SEC) * 2000;
		const decoder = new TextDecoder();
		let text = '';
		for await (const chunk of stream) {
			this._armIdle(abort, idleMs);
			text += decoder.decode(chunk, { stream: true });
			const lines = text.split(/\r?\n/);
			text = lines.pop() || '';
			for (const line of lines) {
				if (!line.startsWith('data:')) {
					continue;
				}
				const payload = line.slice(5).trim();
				if (payload === 'initialized') {
					await client.pushSend(hub, session);
					continue;
				}
				if (client.sessionId !== session) {
					return true;
				}
				await this._payload(payload);
			}
		}
		return false;
	}

	/**
	 * @param {string} payload JSON frame; keep-alive frames are empty objects
	 */
	async _payload(payload) {
		const messages = JSON.parse(payload)?.M;
		for (let message of Array.isArray(messages) ? messages : []) {
			if (typeof message === 'string') {
				try {
					message = JSON.parse(message); // strings arrive as '"got it"'
				} catch {
					// a plain string
				}
			}
			if (message === SESSION_REJECTED) {
				await this.opts.client.login();
				throw new Error('the cloud rejected the session');
			}
			if (message === SESSION_ACCEPTED) {
				this._accepted();
			} else if (message && typeof message === 'object') {
				this._accepted(); // only an accepted session gets data
				try {
					this.opts.onMessage(message);
				} catch (e) {
					this.log.debug(`Live updates: a message could not be used: ${/** @type {Error} */ (e)?.message}`);
				}
			}
		}
	}

	_accepted() {
		if (this.connected || this.stopped) {
			return;
		}
		this.connected = true;
		if (this.wasConnected) {
			this.log.debug('Live updates: connected again');
			this.opts.onReconnected();
		} else {
			this.wasConnected = true;
			this.log.info('Live updates of the cloud are connected');
		}
	}

	/**
	 * @param {AbortController} abort connection to end
	 * @param {number} ms longest silence
	 */
	_armIdle(abort, ms) {
		this._clearIdle();
		this.idleTimer = this.opts.setTimeout(() => abort.abort(new Error('nothing received')), ms);
	}

	_clearIdle() {
		this.opts.clearTimeout(this.idleTimer);
		this.idleTimer = null;
	}
}

/**
 * Take over a pushed message: measured values are written at once, any other
 * change is fetched with a poll. Thermostats connected to the local gateway are
 * left out, their values come from there.
 *
 * @param {any} adapter adapter instance
 * @param {Record<string, any>} message pushed message
 * @returns {boolean} a poll is needed
 */
function applyPushMessage(adapter, message) {
	const list = key => (Array.isArray(message[key]) ? message[key].filter(x => x && typeof x === 'object') : []);
	const isLocal = serial => !!adapter.local?.isConnected(serial);
	/** @type {Array<[string, string]>} thermostat id and serial number */
	const known = Object.entries(adapter.thermostatSerial);
	const idOf = serial => known.find(([, s]) => s === serial)?.[0];

	// A group change does not name the thermostats it is about.
	let poll = list('Groups').length > 0 && (!known.length || known.some(([, s]) => !isLocal(s)));

	for (const item of list('ThermostatRealTimes')) {
		const serial = String(item.SerialNumber ?? '');
		const id = idOf(serial);
		if (!id || isLocal(serial)) {
			continue;
		}
		const devId = `groups.${safeId(adapter.thermostatGroup[id])}.thermostats.${safeId(id)}`;
		const room = numToC(item.RoomTemperature);
		const floor = numToC(item.FloorTemperature);
		if (room !== null) {
			adapter.safeSetState(`${devId}.temperature.room`, { val: room, ack: true });
		}
		if (floor !== null) {
			adapter.safeSetState(`${devId}.temperature.floor`, { val: floor, ack: true });
		}
		if (typeof item.Heating === 'boolean') {
			adapter.safeSetState(`${devId}.heating`, { val: item.Heating, ack: true });
		}
		// The poll also warns, notifies and releases or blocks writes.
		if (typeof item.Online === 'boolean' && item.Online !== adapter.lastOnline[id]) {
			poll = true;
		}
	}

	for (const item of list('Thermostats')) {
		const serial = String(item.SerialNumber ?? '');
		if (item.Action !== ACTION_UPDATE || !isLocal(serial)) {
			poll = true;
		}
	}
	return poll;
}

module.exports = { CloudPush, applyPushMessage };
