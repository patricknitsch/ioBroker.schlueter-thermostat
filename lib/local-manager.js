/* eslint-disable jsdoc/require-jsdoc */
'use strict';

// ============================================================================
// Local control (in testing) – glue between the adapter and the local device gateway
//
// Local values go into the SAME per-thermostat states as the cloud values
// (groups.<G>.thermostats.<T>.*). While a thermostat is connected locally,
// the local values win and the cloud poll skips those states.
//
// Additional states:
//   info.localListening, info.localUpstreamStatus, info.localUpstreamFingerprint,
//   info.localConnected, info.localThermostats, info.localLastEvent  gateway status
//   <thermostat>.info.connection                           cloud / relay / local
//   <thermostat>.energy.loadWatts / estimatedToday / estimatedTotal
//   <thermostat>.apply.scheduleProgram.day<N>.event<M>.*  editable schedule (WD5)
// ============================================================================

const fs = require('node:fs');
const path = require('node:path');

const dns = require('node:dns').promises;
const netMod = require('node:net');
const { LocalGateway } = require('./local/gateway');
const { profileFromJson, profileToJson } = require('./local/handler-wg4');
const { localAddresses, isPrivateIPv4 } = require('./local/net');
const { ensureCertificate } = require('./local/cert');
const P = require('./local/protocol');
const W = require('./local/wd5');
const { sendNotification } = require('./notificationManager');
const { raiseSystemNotification } = require('./systemNotification');
const { registerUsedResource } = require('./usedResources');

/**
 * Open and immediately close a TCP connection.
 *
 * @param {string} host address
 * @param {number} port port
 * @param {number} [timeoutMs] timeout
 * @returns {Promise<boolean>} the port accepted the connection
 */
function tcpProbe(host, port, timeoutMs = 3000) {
	return new Promise(resolve => {
		const socket = netMod.connect({ host, port });
		const done = ok => {
			socket.destroy();
			resolve(ok);
		};
		socket.setTimeout(timeoutMs, () => done(false));
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
	});
}
const { writeScheduleStates } = require('./writers');
const { ensureContainer } = require('./objects');

const STORE_NAME = 'local-gateway.json';
/** Warn when no thermostat connected within this time after the start. */
const NO_CONNECTION_WARN_MS = 10 * 60_000;
/** A lost local connection is reported only if it stays lost this long (reconnects, relay return). */
const LOST_GRACE_MS = 2 * 60_000;
/** A thermostat that was disconnected is usually back within a minute (reported: 33 and 46 s). */
const READBACK_WARN_MS = 90_000;

/** Local value -> state of the thermostat (same ids and units as the cloud). */
const MAIN_STATES = {
	online: 'online',
	heating: 'heating',
	roomTemperature: 'temperature.room',
	floorTemperature: 'temperature.floor',
	regulationMode: 'regulationMode',
	manualSetpoint: 'setpoint.manual',
	comfortSetpoint: 'setpoint.comfort',
	frostProtectionSetpoint: 'setpoint.frostProtection',
	comfortEnd: 'endTime.comfort',
	boostEnd: 'endTime.boost',
	vacationEnabled: 'vacation.enabled',
	vacationSetpoint: 'vacation.temperature',
	vacationBegin: 'vacation.begin',
	vacationEnd: 'vacation.end',
	room: 'info.thermostatName',
	firmware: 'info.softwareVersion',
};

/** States only the local gateway provides. */
const LOCAL_ONLY_STATES = {
	'info.connection': {
		name: 'Connection (cloud / relay / local)',
		type: 'string',
		role: 'text',
		states: { cloud: 'Cloud', relay: 'Relay (local + cloud)', local: 'Local only' },
	},
	'energy.loadWatts': { name: 'Heating load', type: 'number', role: 'value.power', unit: 'W' },
	'energy.estimatedToday': {
		name: 'Energy today (estimated from heating time x load)',
		type: 'number',
		role: 'value.energy',
		unit: 'kWh',
	},
	'energy.estimatedTotal': {
		name: 'Energy total (estimated from heating time x load)',
		type: 'number',
		role: 'value.energy',
		unit: 'kWh',
	},
};

class LocalManager {
	/**
	 * @param {any} adapter adapter instance
	 */
	constructor(adapter) {
		this.adapter = adapter;
		this.cfg = adapter.config;
		this.mode = String(this.cfg.localMode || 'off');
		this.gateway = null;
		this.dataDir = '';
		this.store = { pin: '', lastIp: '', profiles: {}, energy: {} };
		/** serial -> {at, heating} last heating report (energy estimate) */
		this.heatingTrack = new Map();
		this.lastStoreSave = 0;
		/** serial -> devId */
		this.devBySerial = new Map();
		/** serial -> pending fields while the device is not known yet */
		this.pending = new Map();
		this.ensured = new Set();
		/** serial -> last values reported locally (while connected) */
		this.values = new Map();
		/** serial -> last schedule reported locally (days with events) */
		this.schedules = new Map();
		/** devId -> schedule last written into apply.scheduleProgram */
		this.programShown = new Map();
		/** @type {(() => void)|null} called when a thermostat connects or disconnects locally */
		this.onConnectionChange = null;
		/** @type {any} timer of the "no thermostat connected" warning */
		this.noConnectionTimer = null;
		this.warnedNoConnection = false;
		/** IP -> time (ms) a thermostat last tried to connect while local control is off (stale DNS record) */
		this.staleDnsClients = new Map();
		/** serial -> timer of a pending "local connection lost" notification */
		this.lostTimers = new Map();
		/** serials whose loss was reported */
		this.lostReported = new Set();
		/** serial -> weekly schedule sent, to be compared with the next upload @type {Map<string, {week: any[], away: boolean, timer: any}>} */
		this.readbacks = new Map();
		this.stopping = false;
		/** devId -> connection value last written */
		this.shownConnection = new Map();
		/** @type {import('node:net').Server|null} passive port watch in mode off */
		this.staleWatch = null;
		/** DNS check result on start, if the hostname did not point to a local host */
		this.dnsHint = '';
	}

	get enabled() {
		return this.mode === 'relay' || this.mode === 'local';
	}

	get allowCommands() {
		return this.enabled && this.cfg.localAllowCommands === true;
	}

	/**
	 * While every thermostat is connected locally, the cloud only delivers
	 * what the local connection cannot (energy, vacation dates), so it is
	 * polled less often.
	 *
	 * @param {string[]} serials serial numbers of all thermostats on the account
	 * @param {number} baseMs normal poll interval
	 * @returns {number} poll interval in ms
	 */
	cloudPollIntervalMs(serials, baseMs) {
		const slowMs = Math.max(0, Math.trunc(Number(this.cfg.localCloudPollSec) || 0)) * 1000;
		if (!this.enabled || !slowMs || !serials.length || !serials.every(s => this.isConnected(s))) {
			return baseMs;
		}
		return Math.max(baseMs, slowMs);
	}

	/**
	 * In local-only mode the thermostat never talks to the cloud: a cloud
	 * write would be accepted there but never reach the device.
	 *
	 * @returns {string|null} why a cloud apply must be blocked, or null
	 */
	cloudApplyBlockedReason() {
		if (this.mode !== 'local') {
			return null;
		}
		const hint = this.allowCommands
			? 'not supported locally yet, or the thermostat is not connected locally'
			: 'enable "Send commands locally"';
		return `in local-only mode it cannot reach the thermostat (${hint}).`;
	}

	// ------------------------------------------------------------------------

	async start() {
		await this._loadKnownSerials();
		// Every thermostat starts on the cloud; the gateway reports local connections.
		for (const [serial, devId] of this.devBySerial) {
			await this._syncConnection(serial, devId, 'start');
		}
		if (!this.enabled) {
			await this._checkStaleDnsRecord();
			await this._watchStaleDnsRecord();
			return;
		}
		const a = this.adapter;
		a.log.info(`Local control enabled in "${this.mode}" mode.`);

		await this._ensureRootObjects();

		this.dataDir = this._instanceDataDir();
		this._loadStore();

		const host = String(this.cfg.localUpstreamHost || '').trim();
		let cert;
		try {
			cert = ensureCertificate(this.dataDir, host || 'thermostat-gateway.local');
			if (cert.created) {
				a.log.info(`Local gateway: created a self-signed certificate in ${this.dataDir}`);
			}
		} catch (e) {
			a.log.error(`Local gateway: cannot create certificate: ${e?.message || e}`);
			return;
		}

		const listenPort = this._port(this.cfg.localListenPort, 9513);
		const profiles = new Map();
		for (const [serial, data] of Object.entries(this.store.profiles || {})) {
			const p = profileFromJson(data);
			if (p) {
				profiles.set(serial, p);
			}
		}

		const gw = new LocalGateway({
			mode: this.mode === 'local' ? 'local' : 'relay',
			cert: cert.cert,
			key: cert.key,
			listenPort,
			upstreamHost: host,
			upstreamPort: this._port(this.cfg.localUpstreamPort, listenPort),
			upstreamIp: String(this.cfg.localUpstreamIp || '').trim(),
			upstreamPin: String(this.cfg.localUpstreamFingerprint || '').trim() || this.store.pin || '',
			cachedUpstreamIp: this.store.lastIp || '',
			profiles,
			allowedSerials: new Set(this.devBySerial.keys()),
			// the adapter's timers: cleared by ioBroker on unload
			timerHost: a,
		});
		this.gateway = gw;

		gw.on('log', (level, text) => {
			const fn = level === 'warn' ? 'warn' : level === 'info' ? 'info' : 'debug';
			a.log[fn](`Local gateway: ${text}`);
			a.safeSetState('info.localLastEvent', { val: text.slice(0, 500), ack: true });
		});
		gw.on('state', (serial, fields) => this._onState(serial, fields).catch(() => {}));
		gw.on('profile', (serial, profile) => {
			this.store.profiles[serial] = profileToJson(profile);
			this._saveStore();
		});
		gw.on('resolved', ip => {
			this.store.lastIp = ip;
			this._saveStore();
		});
		gw.on('pin', fp => {
			this.store.pin = fp;
			this._saveStore();
		});
		gw.on('upstream', status => {
			a.safeSetState('info.localUpstreamStatus', { val: status, ack: true });
			a.safeSetState('info.localUpstreamFingerprint', { val: gw.upstreamFingerprint || '', ack: true });
		});
		gw.on('unknownProtocol', info => {
			a.log.warn(
				`Local gateway: the thermostat at ${info.who} uses a protocol that is not understood yet ` +
					'(traffic is passed through unchanged and logged at debug level). Please report a debug log.',
			);
		});

		if (this.mode === 'relay' && !host && !this.cfg.localUpstreamIp) {
			a.log.warn(
				'Local gateway: no hostname/IP of the vendor device gateway configured – relaying is not possible. ' +
					'The SNI of incoming connections is logged at debug level to help finding it.',
			);
		}

		try {
			await gw.start();
			void registerUsedResource(a, 'tcpPort', { port: listenPort });
			a.safeSetState('info.localListening', { val: true, ack: true });
			a.safeSetState('info.localThermostats', { val: 0, ack: true });
			await this._checkDnsRecordOnStart(host);
			this._startNoConnectionWatch();
		} catch (e) {
			a.log.error(`Local gateway: ${e?.message || e}`);
			a.safeSetState('info.localListening', { val: false, ack: true });
			a.safeSetState('info.localThermostats', { val: -1, ack: true });
			this.gateway = null;
		}
	}

	/**
	 * Check how the gateway hostname resolves on this host and whether the
	 * gateway port answers there. Used by the "Check DNS" button and on start.
	 *
	 * @param {string} host hostname of the vendor gateway
	 * @param {number} port local gateway port
	 * @returns {Promise<{ok: boolean, addresses: string[], local: string|null, portOpen: boolean|null, text: string}>} result
	 */
	async diagnose(host, port) {
		const name = String(host || '').trim();
		if (!name) {
			return {
				ok: false,
				addresses: [],
				local: null,
				portOpen: null,
				text: 'No hostname of the device gateway configured.',
			};
		}
		let addresses = [];
		try {
			addresses = (await dns.lookup(name, { all: true, family: 4 })).map(x => x.address);
		} catch (e) {
			return {
				ok: false,
				addresses,
				local: null,
				portOpen: null,
				text: `${name} cannot be resolved on this host (${e?.code || e?.message || e}).`,
			};
		}
		const own = localAddresses();
		const local = addresses.find(ip => own.has(ip) || isPrivateIPv4(ip)) || null;
		if (!local) {
			return {
				ok: false,
				addresses,
				local,
				portOpen: null,
				text:
					`On this host, ${name} resolves to ${addresses.join(', ')} (the vendor cloud). ` +
					'Either the local DNS record is missing, or this host uses another DNS server than the ' +
					'thermostat (typical for Docker). What counts is the thermostat: check its queries in the ' +
					'DNS log (e.g. Pi-hole query log) or simply power-cycle it and watch for a connection.',
			};
		}
		const portOpen = await tcpProbe(local, port);
		const where = own.has(local) ? 'this host' : 'a local address';
		return {
			ok: portOpen,
			addresses,
			local,
			portOpen,
			text: portOpen
				? `OK: ${name} resolves to ${local} (${where}) and port ${port} answers. ` +
					'Power-cycle the thermostat so it uses the record.'
				: `${name} resolves to ${local} (${where}), but port ${port} does not answer there ` +
					'(gateway not running, firewall, or Docker port not published).',
		};
	}

	/**
	 * Relay / local mode: log how the hostname resolves on this host. This is
	 * only a hint – this host may use another DNS server than the thermostat
	 * (e.g. Docker), so the reliable signal is the no-connection warning.
	 *
	 * @param {string} host hostname of the vendor gateway
	 */
	async _checkDnsRecordOnStart(host) {
		if (!host) {
			return;
		}
		const r = await this.diagnose(host, this.gateway?.port || this._port(this.cfg.localListenPort, 9513));
		this.dnsHint = r.local ? '' : r.text;
		this.adapter.log[r.local ? 'info' : 'debug'](`Local gateway: DNS check – ${r.text}`);
	}

	/**
	 * Notify when a thermostat stays disconnected from the local gateway, and
	 * when it is back after such a notification.
	 *
	 * @param {string} serial serial number
	 * @param {string} devId device id
	 * @param {boolean} online connected locally
	 */
	_watchLocalConnection(serial, devId, online) {
		const pending = this.lostTimers.get(serial);
		if (pending) {
			this._clearTimer(pending);
			this.lostTimers.delete(serial);
		}
		const a = this.adapter;
		if (online) {
			if (this.lostReported.delete(serial)) {
				this._deviceName(devId).then(name => {
					a.log.info(`Local gateway: local connection of ${name} restored`);
					if (this.cfg.notifyOnLocalConnectionRestored !== false) {
						raiseSystemNotification(a, 'deviceConnection', `✅ Local connection restored: ${name}`);
						sendNotification(a, `✅ Local connection restored: ${name}`).catch(() => {});
					}
				});
			}
			return;
		}
		if (this.stopping || !this.enabled) {
			return;
		}
		const set = a.setTimeout ? a.setTimeout.bind(a) : setTimeout;
		this.lostTimers.set(
			serial,
			set(() => {
				this.lostTimers.delete(serial);
				if (this.stopping || this.isConnected(serial)) {
					return;
				}
				this.lostReported.add(serial);
				this._deviceName(devId).then(name => {
					a.log.warn(`Local gateway: local connection of ${name} lost for ${LOST_GRACE_MS / 60_000} minutes`);
					if (this.cfg.notifyOnLocalConnectionLost !== false) {
						raiseSystemNotification(a, 'deviceConnection', `⚠️ Local connection lost: ${name}`);
						sendNotification(a, `⚠️ Local connection lost: ${name}`).catch(() => {});
					}
				});
			}, LOST_GRACE_MS),
		);
	}

	/**
	 * A thermostat only confirms that it received a schedule and does not upload
	 * it by itself. It does so on every new connection, so make it connect again
	 * and compare. Runs in the background: it takes up to about 90 seconds.
	 *
	 * @param {string} serial serial number
	 * @param {any[]} week schedule that was sent
	 */
	_startReadback(serial, week) {
		if (this.stopping || !this.gateway) {
			return;
		}
		const a = this.adapter;
		const previous = this.readbacks.get(serial);
		if (previous) {
			this._clearTimer(previous.timer);
		}
		const set = a.setTimeout ? a.setTimeout.bind(a) : setTimeout;
		const timer = set(() => {
			// Still compared when the thermostat comes back later.
			a.log.warn(
				`Local gateway: thermostat ${serial} received the weekly schedule, but has not confirmed within ` +
					`${READBACK_WARN_MS / 1000} s that it kept it; this is checked once it reports its schedule`,
			);
		}, READBACK_WARN_MS);
		this.readbacks.set(serial, { week, away: !this.isConnected(serial), timer });
		this.gateway.reconnect(serial, 'reconnecting to check the weekly schedule');
	}

	/**
	 * @param {string} serial serial number
	 * @param {Record<string, any>} fields values reported by the gateway
	 */
	_checkReadback(serial, fields) {
		const readback = this.readbacks.get(serial);
		if (!readback) {
			return;
		}
		if (fields.online === false) {
			readback.away = true;
		}
		// Only what the thermostat itself uploads on a new connection is what it kept.
		if (!readback.away || !fields.scheduleReported) {
			return;
		}
		this._clearTimer(readback.timer);
		this.readbacks.delete(serial);
		const log = this.adapter.log;
		if (W.sameSchedule(readback.week, JSON.parse(fields.schedule))) {
			log.info(`Local gateway: thermostat ${serial} kept the new weekly schedule`);
		} else {
			log.warn(
				`Local gateway: thermostat ${serial} did not keep the weekly schedule it was sent; ` +
					'the states show the schedule it uses – check it and send it again',
			);
		}
	}

	/**
	 * State of a lost local connection, for the offline message of the cloud poll.
	 *
	 * @param {string} serial serial number
	 * @returns {'waiting'|'reported'|null} grace time runs; the user was notified; neither (also if that message is switched off)
	 */
	localLoss(serial) {
		if (this.lostTimers.has(serial)) {
			return 'waiting';
		}
		return this.lostReported.has(serial) && this.cfg.notifyOnLocalConnectionLost !== false ? 'reported' : null;
	}

	/**
	 * @param {string} devId device id
	 * @returns {Promise<string>} name of the thermostat for messages
	 */
	async _deviceName(devId) {
		try {
			const obj = await this.adapter.safeGetObject?.(devId);
			const name = obj?.common?.name;
			return typeof name === 'string' && name ? name : devId;
		} catch {
			return devId;
		}
	}

	/**
	 * @param {any} t timer
	 */
	_clearTimer(t) {
		const clear = this.adapter.clearTimeout ? this.adapter.clearTimeout.bind(this.adapter) : clearTimeout;
		clear(t);
	}

	_startNoConnectionWatch() {
		this._clearNoConnectionWatch();
		const set = this.adapter.setTimeout ? this.adapter.setTimeout.bind(this.adapter) : setTimeout;
		this.noConnectionTimer = set(() => {
			this.noConnectionTimer = null;
			if (!this.gateway || this.gateway.connected.length) {
				return;
			}
			this.warnedNoConnection = true;
			const host = String(this.cfg.localUpstreamHost || '').trim() || '(hostname not set)';
			const hint = this.dnsHint ? ` Hint: ${this.dnsHint}` : '';
			const text = `No thermostat has connected to the local gateway for ${NO_CONNECTION_WARN_MS / 60_000} minutes. Check the DNS record for ${host}, the port ${this.gateway.port} and power-cycle the thermostat.${hint}`;
			this.adapter.log.warn(`Local gateway: ${text}`);
			if (this.cfg.notifyOnLocalConnectionLost !== false) {
				raiseSystemNotification(this.adapter, 'localGateway', `⚠️ ${text}`);
				sendNotification(this.adapter, `⚠️ ${text}`).catch(() => {});
			}
		}, NO_CONNECTION_WARN_MS);
	}

	_clearNoConnectionWatch() {
		if (this.noConnectionTimer) {
			const clear = this.adapter.clearTimeout ? this.adapter.clearTimeout.bind(this.adapter) : clearTimeout;
			clear(this.noConnectionTimer);
			this.noConnectionTimer = null;
		}
	}

	/** @returns {string} data directory of the instance ('' if unknown) */
	_instanceDataDir() {
		try {
			// loaded here so the module can be used without a running js-controller (tests)
			return require('@iobroker/adapter-core').getAbsoluteInstanceDataDir(this.adapter);
		} catch {
			return '';
		}
	}

	/**
	 * How the thermostat is connected right now, from the gateway itself
	 * (not from events, which may arrive in another order than they happened).
	 *
	 * @param {string} serial serial number
	 * @returns {'cloud'|'relay'|'local'} connection
	 */
	_connectionOf(serial) {
		if (!this.gateway || !this.isConnected(serial)) {
			return 'cloud';
		}
		return this.gateway.isRelayed(serial) ? 'relay' : 'local';
	}

	/**
	 * @param {string} serial serial number
	 * @param {string} devId device id
	 * @param {string} reason for the debug log
	 */
	async _syncConnection(serial, devId, reason) {
		await this._ensureDeviceObjects(devId);
		// determined after the await: the gateway may have changed meanwhile
		this._showConnection(devId, this._connectionOf(serial), reason);
	}

	/**
	 * Write the connection state if it changed.
	 *
	 * @param {string} devId device id
	 * @param {'cloud'|'relay'|'local'} val connection
	 * @param {string} reason for the debug log
	 */
	_showConnection(devId, val, reason) {
		if (this.shownConnection.get(devId) === val) {
			return;
		}
		this.shownConnection.set(devId, val);
		this.adapter.log.debug(`Local gateway: ${devId}.info.connection = ${val} (${reason})`);
		this.adapter.safeSetState(`${devId}.info.connection`, { val, ack: true });
	}

	/**
	 * Local control is off: listen passively on the gateway port. A thermostat
	 * that still connects here proves that a local DNS record sends it to this
	 * host – reliable also where this host resolves names differently (Docker).
	 * Only done if local control has been used before, so no port is opened
	 * for users who never enabled it.
	 */
	async _watchStaleDnsRecord() {
		const a = this.adapter;
		const dataDir = this._instanceDataDir();
		if (!dataDir || !fs.existsSync(path.join(dataDir, STORE_NAME))) {
			return;
		}
		const port = this._port(this.cfg.localListenPort, 9513);
		const warned = new Set();
		const server = netMod.createServer(socket => {
			const who = String(socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
			socket.destroy();
			this.staleDnsClients.set(who, Date.now());
			if (warned.has(who)) {
				return;
			}
			warned.add(who);
			const text =
				`Local control is off, but a thermostat (${who}) is trying to connect to this host on port ${port}. ` +
				'A local DNS record still sends it here, so it cannot reach the cloud and shows offline. ' +
				'Remove the DNS record and power-cycle the thermostat, or switch local mode to "Relay".';
			a.log.warn(text);
			if (this.cfg.notifyOnThermostatOffline !== false) {
				raiseSystemNotification(a, 'localGateway', `⚠️ ${text}`);
				sendNotification(a, `⚠️ ${text}`).catch(() => {});
			}
		});
		server.on('error', e => a.log.debug(`Local gateway: cannot watch port ${port}: ${e?.message || e}`));
		server.listen(port, () => {
			a.log.debug(`Local gateway: watching port ${port} for redirected thermostats`);
			void registerUsedResource(a, 'tcpPort', { port });
		});
		this.staleWatch = server;
	}

	/**
	 * Local control is off, but a local DNS record may still send the
	 * thermostat here – then it reaches neither this host nor the cloud.
	 */
	async _checkStaleDnsRecord() {
		const host = String(this.cfg.localUpstreamHost || '').trim();
		if (!host) {
			return;
		}
		try {
			const addrs = await dns.lookup(host, { all: true });
			const own = localAddresses();
			const hit = addrs.find(x => own.has(x.address) || isPrivateIPv4(x.address));
			if (hit) {
				this.adapter.log.warn(
					`Local control is off, but ${host} still resolves to the local address ${hit.address} ` +
						'(local DNS record). ' +
						'The thermostat cannot reach the cloud and shows offline. Remove the local DNS record ' +
						'(e.g. in Pi-hole) and power-cycle the thermostat, or switch local mode to "Relay".',
				);
			}
		} catch {
			// name not resolvable here – nothing to warn about
		}
	}

	async stop() {
		this.stopping = true;
		this._clearNoConnectionWatch();
		for (const t of this.lostTimers.values()) {
			this._clearTimer(t);
		}
		this.lostTimers.clear();
		for (const r of this.readbacks.values()) {
			this._clearTimer(r.timer);
		}
		this.readbacks.clear();
		if (this.staleWatch) {
			this.staleWatch.close();
			this.staleWatch = null;
		}
		if (this.enabled && this.dataDir) {
			this._saveStore();
		}
		const gw = this.gateway;
		this.gateway = null;
		if (gw) {
			await gw.stop();
		}
	}

	// ------------------------------------------------------------------------
	// Mapping serial -> device
	// ------------------------------------------------------------------------

	/**
	 * Called from the cloud poll for every thermostat.
	 *
	 * @param {string} serial serial number
	 * @param {string} devId device id
	 */
	registerThermostat(serial, devId) {
		if (!serial) {
			return;
		}
		const known = this.devBySerial.get(serial);
		this.devBySerial.set(serial, devId);
		// Every poll re-checks the shown connection against the gateway (self-healing).
		this._syncConnection(serial, devId, known ? 'poll' : 'new device').catch(() => {});
		this.gateway?.allowedSerials.add(serial);
		if (known !== devId && this.pending.has(serial)) {
			const fields = this.pending.get(serial);
			this.pending.delete(serial);
			this._onState(serial, fields).catch(() => {});
		}
	}

	async _loadKnownSerials() {
		try {
			const objs = await this.adapter.getAdapterObjectsAsync();
			for (const [fullId, obj] of Object.entries(objs || {})) {
				if (obj?.type === 'device' && obj.native?.serialNumber) {
					const id = fullId.startsWith(`${this.adapter.namespace}.`)
						? fullId.slice(this.adapter.namespace.length + 1)
						: fullId;
					this.devBySerial.set(String(obj.native.serialNumber), id);
				}
			}
		} catch (e) {
			this.adapter.log.debug(`Local gateway: cannot read known thermostats: ${e?.message || e}`);
		}
	}

	// ------------------------------------------------------------------------
	// Commands
	// ------------------------------------------------------------------------

	/**
	 * @param {string} serial serial number
	 * @returns {boolean} the thermostat is connected to the local gateway
	 */
	isConnected(serial) {
		return !!this.gateway && this.gateway.connected.includes(serial);
	}

	/**
	 * Main states (relative to the device) the local gateway currently provides.
	 *
	 * @param {string} serial serial number
	 * @returns {Set<string>} state ids
	 */
	localStateIds(serial) {
		const out = new Set(['online']);
		for (const key of Object.keys(this.values.get(serial) || {})) {
			if (MAIN_STATES[key]) {
				out.add(MAIN_STATES[key]);
			} else if (key === 'schedule') {
				out.add('schedule');
			}
		}
		return out;
	}

	/**
	 * @param {string} serial serial number
	 * @returns {boolean} a local command can be sent now
	 */
	canCommand(serial) {
		return this.allowCommands && !!this.gateway && this.gateway.canCommand(serial);
	}

	/**
	 * Apply a mode locally. Supported: schedule, manual (permanent hold);
	 * WD5 also comfort, boost, eco, frost protection, vacation and the
	 * weekly schedule (scheduleProgram).
	 *
	 * @param {string} modeFolder apply folder name
	 * @param {string} serial serial number
	 * @param {string} devPrefix device id
	 * @returns {Promise<boolean>} true if handled locally
	 */
	async apply(modeFolder, serial, devPrefix) {
		if (!this.canCommand(serial)) {
			return false;
		}
		const a = this.adapter;
		const gw = /** @type {InstanceType<typeof LocalGateway>} */ (this.gateway);
		const info = gw.info(serial);
		const readNum = async (id, def, min, max) => {
			const st = await a.getStateAsync(`${devPrefix}.apply.${id}`);
			const n = Number(st?.val);
			return Math.min(max, Math.max(min, Number.isFinite(n) ? n : def));
		};
		const halfDegree = n => Math.round(n * 2) / 2;

		if (info?.variant === 'wd5') {
			let tz = info.timeZoneSec;
			if (tz === null) {
				const id = devPrefix.split('.').pop() || '';
				tz = Number(a.thermostatTimeZoneSec?.[id]) || 0;
			}
			/** @type {{mode?: number, tempC?: number, end?: Date|null, vacation?: object, schedule?: Array<any>}|null} */
			let change = null;
			if (modeFolder === 'schedule') {
				change = { mode: W.MODE_SCHEDULE };
			} else if (modeFolder === 'manual') {
				change = { mode: W.MODE_MANUAL, tempC: halfDegree(await readNum('manual.setpoint', 21, 5, 35)) };
			} else if (modeFolder === 'comfort') {
				const tempC = halfDegree(await readNum('comfort.setpoint', 22, 12, 35));
				const minutes = Math.trunc(await readNum('comfort.durationMinutes', 180, 1, 1440));
				change = { mode: W.MODE_COMFORT, tempC, end: W.localIn(minutes, tz) };
			} else if (modeFolder === 'boost') {
				const minutes = Math.trunc(await readNum('boost.durationMinutes', 60, 1, 1440));
				change = { mode: W.MODE_BOOST, end: W.localIn(minutes, tz) };
			} else if (modeFolder === 'eco') {
				change = { mode: W.MODE_ECO };
			} else if (modeFolder === 'frostProtection') {
				change = { mode: W.MODE_FROST };
			} else if (modeFolder === 'vacation') {
				const read = async id => (await a.getStateAsync(`${devPrefix}.apply.vacation.${id}`))?.val;
				const enabled = (await read('enabled')) === true;
				const begin = W.parseDay(String((await read('begin')) ?? ''));
				const end = W.parseDay(String((await read('end')) ?? ''));
				if (enabled && (!begin || !end)) {
					throw new Error('vacation begin/end must be days like 2027-01-01');
				}
				const vacation = { enabled, begin, end };
				const current = this.values.get(serial)?.regulationMode;
				const mode = W.vacationMode(vacation, current, W.localIn(0, tz));
				change = mode === undefined ? { vacation } : { mode, vacation };
			} else if (modeFolder === 'scheduleProgram') {
				const week = await this._readScheduleProgram(serial, devPrefix);
				// The check costs a reconnect; an earlier schedule not checked yet proves nothing.
				if (
					!this.readbacks.has(serial) &&
					JSON.stringify(week) === JSON.stringify(this.schedules.get(serial))
				) {
					a.log.info(`Local gateway: thermostat ${serial} already has this weekly schedule`);
					return true;
				}
				change = { schedule: week };
			}
			if (!change) {
				return false;
			}
			await gw.setModeWd5(serial, change);
			if (change.schedule) {
				this._startReadback(serial, change.schedule);
			}
		} else if (modeFolder === 'schedule') {
			await gw.setMode(serial, P.REGULATION_SCHEDULE);
		} else if (modeFolder === 'manual') {
			await gw.setMode(serial, P.REGULATION_MANUAL, halfDegree(await readNum('manual.setpoint', 21, 5, 35)));
		} else {
			return false;
		}
		a.log.info(`Local gateway: applied "${modeFolder}" to thermostat ${serial} locally`);
		return true;
	}

	// ------------------------------------------------------------------------
	// States
	// ------------------------------------------------------------------------

	async _onState(serial, fields) {
		const a = this.adapter;
		this._checkReadback(serial, fields);
		if (this.gateway) {
			a.safeSetState('info.localConnected', { val: this.gateway.connected.join(','), ack: true });
			a.safeSetState('info.localThermostats', { val: this.gateway.connected.length, ack: true });
		}
		const devId = this.devBySerial.get(serial);
		if (!devId) {
			this.pending.set(serial, { ...(this.pending.get(serial) || {}), ...fields });
			return;
		}
		await this._ensureDeviceObjects(devId);
		this._writeMainStates(serial, devId, fields);
		this.adapter.activeSetpoint?.schedule(devId);

		if (fields.online === true && this.warnedNoConnection) {
			this.warnedNoConnection = false;
			a.log.info(`Local gateway: thermostat ${serial} is connected now – the DNS record works.`);
		}
		if (fields.online !== undefined) {
			this._watchLocalConnection(serial, devId, fields.online === true);
		}
		if (fields.online !== undefined && this.onConnectionChange) {
			try {
				this.onConnectionChange();
			} catch {
				// ignore
			}
		}
		if (fields.online !== undefined) {
			this._showConnection(devId, this._connectionOf(serial), fields.online ? 'connected' : 'disconnected');
		}
		if (typeof fields.schedule === 'string') {
			await this._writeSchedule(serial, devId, fields.schedule);
		}
		const energy = this._trackEnergy(serial, fields);
		if (Number(fields.loadWatts) > 0) {
			a.safeSetState(`${devId}.energy.loadWatts`, { val: Number(fields.loadWatts), ack: true });
		}
		if (energy.energyToday !== undefined) {
			a.safeSetState(`${devId}.energy.estimatedToday`, { val: energy.energyToday, ack: true });
			a.safeSetState(`${devId}.energy.estimatedTotal`, { val: energy.energyTotal, ack: true });
		}
	}

	/**
	 * Write the schedule reported by the thermostat into the same schedule
	 * states the cloud fills (day<WeekDayGrpNo>.event<ScheduleType>).
	 *
	 * @param {string} serial serial number
	 * @param {string} devId device id
	 * @param {string} json schedule as decoded by the gateway
	 */
	async _writeSchedule(serial, devId, json) {
		let days;
		try {
			days = JSON.parse(json);
		} catch {
			return;
		}
		if (!Array.isArray(days) || !days.length) {
			return;
		}
		const schedule = {
			Days: days.map(d => ({
				WeekDayGrpNo: d.day,
				Events: (d.events || []).map((e, i) => ({
					ScheduleType: i,
					Clock: e.time,
					Temperature: Math.round(e.temperature * 100),
					Active: e.active,
					EventIsOnNextDay: e.nextDay,
				})),
			})),
		};
		await writeScheduleStates(this.adapter, devId, schedule);
		this.schedules.set(serial, days);
		await this._writeScheduleProgram(devId, days);
		const known = this.values.get(serial) || {};
		known.schedule = true;
		this.values.set(serial, known);
	}

	/**
	 * Editable copy of the schedule under apply.scheduleProgram, filled with
	 * what the thermostat reported. Only values that changed since the last
	 * report are written, so a reconnect does not throw away edits not applied
	 * yet and an applied week does not rewrite all 126 states.
	 *
	 * @param {string} devId device id
	 * @param {Array<{day: number, events: Array<{time: string, temperature: number, active: boolean}>}>} days schedule
	 */
	async _writeScheduleProgram(devId, days) {
		const prev = this.programShown.get(devId);
		if (prev && JSON.stringify(prev) === JSON.stringify(days)) {
			return;
		}
		const a = this.adapter;
		const base = `${devId}.apply.scheduleProgram`;
		const state = (id, common) => a.safeSetObjectNotExists(id, { type: 'state', common, native: {} });
		const hhmm = t => (/^\d\d:\d\d:00$/.test(t) ? t.slice(0, 5) : t);
		if (!prev) {
			await ensureContainer(a, base, 'folder', 'Weekly schedule (local control, WD5)');
		}
		for (const d of days) {
			const dayId = `${base}.day${d.day}`;
			const prevDay = prev?.find(p => p.day === d.day);
			if (!prevDay) {
				await ensureContainer(a, dayId, 'folder', `Day ${d.day}`);
			}
			for (let i = 0; i < d.events.length; i++) {
				const e = d.events[i];
				const old = prevDay?.events[i];
				const evId = `${dayId}.event${i}`;
				if (!old) {
					await ensureContainer(a, evId, 'folder', `Event ${i}`);
					await state(`${evId}.time`, {
						name: 'Time (HH:MM)',
						type: 'string',
						role: 'text',
						read: true,
						write: true,
					});
					await state(`${evId}.temperature`, {
						name: 'Temperature',
						type: 'number',
						role: 'level.temperature',
						unit: '°C',
						min: 5,
						max: 35,
						read: true,
						write: true,
					});
					await state(`${evId}.active`, {
						name: 'Active',
						type: 'boolean',
						role: 'switch',
						read: true,
						write: true,
					});
				}
				if (!old || old.time !== e.time) {
					a.safeSetState(`${evId}.time`, { val: hhmm(e.time), ack: true });
				}
				if (!old || old.temperature !== e.temperature) {
					a.safeSetState(`${evId}.temperature`, { val: e.temperature, ack: true });
				}
				if (!old || old.active !== e.active) {
					a.safeSetState(`${evId}.active`, { val: e.active, ack: true });
				}
			}
		}
		if (!prev) {
			await state(`${base}.apply`, {
				name: 'Send the weekly schedule to the thermostat (local control)',
				type: 'boolean',
				role: 'button',
				read: false,
				write: true,
				def: false,
			});
		}
		this.programShown.set(devId, days);
	}

	/**
	 * Read apply.scheduleProgram into a complete week. Days and events are
	 * those the thermostat reported; "next day" is kept as it reported it.
	 *
	 * @param {string} serial serial number
	 * @param {string} devPrefix device id
	 * @returns {Promise<Array<{day: number, events: Array<{time: string, temperature: number, active: boolean, nextDay: boolean}>}>>} schedule
	 */
	async _readScheduleProgram(serial, devPrefix) {
		const known = this.schedules.get(serial);
		if (!known) {
			throw new Error('the thermostat has not reported its schedule yet');
		}
		const a = this.adapter;
		const days = [];
		for (const d of known) {
			const events = [];
			for (let i = 0; i < d.events.length; i++) {
				const old = d.events[i];
				const read = async key =>
					(await a.getStateAsync(`${devPrefix}.apply.scheduleProgram.day${d.day}.event${i}.${key}`))?.val;
				const rawTime = await read('time');
				const time = String(rawTime ?? old.time).trim();
				const clock = W.parseClock(time);
				if (!clock) {
					throw new Error(`day ${d.day} event ${i}: invalid time "${time}" (HH:MM)`);
				}
				const t = Number(await read('temperature'));
				const temperature =
					Math.round(Math.min(35, Math.max(5, Number.isFinite(t) ? t : old.temperature)) * 2) / 2;
				const active = await read('active');
				events.push({
					time: [clock.h, clock.m, clock.s].map(v => String(v).padStart(2, '0')).join(':'),
					temperature,
					active: typeof active === 'boolean' ? active : !!old.active,
					nextDay: !!old.nextDay,
				});
			}
			// The thermostat switches by time of day: active events must not go back in time.
			const order = events.filter(e => e.active).map(e => (e.nextDay ? '1' : '0') + e.time);
			for (let i = 1; i < order.length; i++) {
				if (order[i] <= order[i - 1]) {
					throw new Error(`day ${d.day}: the times of the active events must be in ascending order`);
				}
			}
			days.push({ day: d.day, events });
		}
		return days;
	}

	/**
	 * Estimate the energy from the heating time and the heating load. The
	 * thermostat reports whether it heats about once a minute; the time since
	 * the previous report is counted with the heating state of that report.
	 * Gaps longer than 5 minutes (disconnects) are not counted.
	 *
	 * @param {string} serial serial number
	 * @param {Record<string, any>} fields reported values
	 * @returns {Record<string, number>} energyToday / energyTotal in kWh, if changed
	 */
	_trackEnergy(serial, fields) {
		if (fields.online === false) {
			this.heatingTrack.delete(serial);
			return {};
		}
		const now = Date.now();
		const d = new Date(now);
		const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
		const e = (this.store.energy[serial] = this.store.energy[serial] || { day, today: 0, total: 0 });
		if (Number(fields.loadWatts) > 0) {
			e.loadWatts = Number(fields.loadWatts); // device info, sent once per connection
		}
		if (typeof fields.heating !== 'boolean') {
			return {};
		}
		const load = Number(e.loadWatts);
		const prev = this.heatingTrack.get(serial);
		this.heatingTrack.set(serial, { at: now, heating: fields.heating });
		if (e.day !== day) {
			e.day = day;
			e.today = 0;
		}
		if (prev && prev.heating && Number.isFinite(load) && load > 0) {
			const dtMs = now - prev.at;
			if (dtMs > 0 && dtMs <= 5 * 60_000) {
				const kWh = (load * dtMs) / 3_600_000 / 1000;
				e.today += kWh;
				e.total += kWh;
			}
		}
		if (now - this.lastStoreSave > 10 * 60_000) {
			this.lastStoreSave = now;
			this._saveStore();
		}
		const round = v => Math.round(v * 1000) / 1000;
		return { energyToday: round(e.today), energyTotal: round(e.total) };
	}

	/**
	 * Mirror locally reported values into the main states of the device, so
	 * they show the real state of the thermostat in every mode.
	 *
	 * @param {string} serial serial number
	 * @param {string} devId device id
	 * @param {Record<string, any>} fields reported values
	 */
	_writeMainStates(serial, devId, fields) {
		if (fields.online === false) {
			// The cloud poll takes over again.
			this.values.delete(serial);
			return;
		}
		const known = { ...(this.values.get(serial) || {}) };
		for (const [key, val] of Object.entries(fields)) {
			const id = MAIN_STATES[key];
			if (!id || val === undefined || val === null) {
				continue;
			}
			if ((key === 'comfortEnd' || key === 'boostEnd') && !val) {
				continue; // "not set" – keep the last end time, like the cloud path
			}
			known[key] = val;
			this.adapter.safeSetState(`${devId}.${id}`, { val, ack: true });
			if (key === 'online') {
				this.adapter.safeSetState(`${devId}.unreachable`, { val: !val, ack: true });
			}
		}
		this.values.set(serial, known);
	}

	async _ensureDeviceObjects(devId) {
		if (this.ensured.has(devId)) {
			return;
		}
		await this.adapter.safeSetObjectNotExists(`${devId}.info`, {
			type: 'channel',
			common: { name: 'Information' },
			native: {},
		});
		for (const [id, common] of Object.entries(LOCAL_ONLY_STATES)) {
			// Cloud-only users get the connection state only, no empty estimate states.
			if (!this.enabled && id !== 'info.connection') {
				continue;
			}
			await this.adapter.safeSetObjectNotExists(`${devId}.${id}`, {
				type: 'state',
				common: { ...common, read: true, write: false },
				native: {},
			});
		}
		this.ensured.add(devId);
	}

	async _ensureRootObjects() {
		const a = this.adapter;
		const states = {
			localListening: { name: 'Local gateway listening', type: 'boolean', role: 'indicator' },
			localThermostats: {
				name: 'Local gateway: thermostats connected (-1 = gateway not running)',
				type: 'number',
				role: 'value',
			},
			localUpstreamStatus: { name: 'Local gateway: vendor gateway status', type: 'string', role: 'text' },
			localUpstreamFingerprint: {
				name: 'Local gateway: vendor gateway certificate (SHA-256)',
				type: 'string',
				role: 'text',
			},
			localConnected: { name: 'Local gateway: connected thermostats (serials)', type: 'string', role: 'text' },
			localLastEvent: { name: 'Local gateway: last event', type: 'string', role: 'text' },
		};
		for (const [key, common] of Object.entries(states)) {
			await a.safeSetObjectNotExists(`info.${key}`, {
				type: 'state',
				common: { ...common, read: true, write: false },
				native: {},
			});
		}
		a.safeSetState('info.localListening', { val: false, ack: true });
		a.safeSetState('info.localConnected', { val: '', ack: true });
		a.safeSetState('info.localThermostats', { val: -1, ack: true });
		// stale from an earlier run (e.g. relay before local only)
		a.safeSetState('info.localUpstreamStatus', { val: '', ack: true });
		a.safeSetState('info.localUpstreamFingerprint', { val: '', ack: true });
	}

	// ------------------------------------------------------------------------
	// Persistent store (pin + profiles)
	// ------------------------------------------------------------------------

	_loadStore() {
		try {
			const file = path.join(this.dataDir, STORE_NAME);
			if (fs.existsSync(file)) {
				const data = JSON.parse(fs.readFileSync(file, 'utf8'));
				this.store = {
					pin: String(data.pin || ''),
					lastIp: String(data.lastIp || ''),
					profiles: data.profiles || {},
					energy: data.energy || {},
				};
			}
		} catch (e) {
			this.adapter.log.warn(`Local gateway: cannot read ${STORE_NAME}: ${e?.message || e}`);
		}
	}

	_saveStore() {
		try {
			fs.mkdirSync(this.dataDir, { recursive: true });
			fs.writeFileSync(path.join(this.dataDir, STORE_NAME), JSON.stringify(this.store, null, 2), { mode: 0o600 });
		} catch (e) {
			this.adapter.log.warn(`Local gateway: cannot write ${STORE_NAME}: ${e?.message || e}`);
		}
	}

	_port(v, def) {
		const n = Math.trunc(Number(v));
		return Number.isFinite(n) && n > 0 && n < 65536 ? n : def;
	}
}

module.exports = { LocalManager };
