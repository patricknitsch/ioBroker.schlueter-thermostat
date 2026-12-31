/* eslint-disable jsdoc/require-jsdoc */
'use strict';

// ============================================================================
// Local device gateway (BETA) – core
//
// A thermostat that resolves the hostname of the vendor's device gateway to
// this machine (local DNS record) connects here via TLS. The core handles
// everything that is the same for every thermostat series:
//
//  - TLS server, framing, connection lifecycle and timeouts
//  - login detection: each device handler (handler-wg4.js, handler-wd5.js)
//    is asked whether the first message is its login
//  - relay: frames are passed on to the vendor's gateway; the handler decodes
//    them on the way
//  - local answering (local mode, or relay without the vendor's gateway):
//    the handler builds the answers; the vendor's gateway is retried every
//    minute in relay mode
//  - watching the relay: a vendor gateway that stays silent although its
//    connection looks open is replaced by local answers on the same connection
//  - commands with acknowledgement (the handler builds the message)
//  - unknown protocol: byte-for-byte pass-through, logged as hex
//  - the vendor's gateway itself: see upstream.js
//
// Device handler interface:
//   name                               'wg4' | 'wd5'
//   detectLogin(message)               {serial, text, fields?} | null
//   initLink(link)                     sets link.data
//   describe(message)                  text for the debug log
//   isAnswer(message)                  message acknowledges something
//   wantsAnswer(message)               the vendor gateway answers this message
//   answerTimeoutMs                    how long it gets for that while relayed
//   canAnswer(link)                    startAnswering() / answer() are possible
//   startAnswering(link)               frames after the login | null (refuse)
//   answer(link, message)              answer frames | null
//   observe(link, message)             decoded values (thermostat -> us)
//   observeVendor(link, frame, msg)    decoded values (vendor -> thermostat)
//   canCommand(link), timeZoneSec(link)
//   command(link, change)              {build(seq), done()}
// ============================================================================

const { EventEmitter } = require('node:events');
const tls = require('node:tls');

const { Message, FrameReader, encodeFrame } = require('./protobuf');
const { VendorGateway, UPSTREAM_STATUS } = require('./upstream');
const { createTimers } = require('./timers');
const { Wg4Handler } = require('./handler-wg4');
const { Wd5Handler } = require('./handler-wd5');

const FIELD_SEQUENCE = 1;
const FIELD_ACKNOWLEDGED = 3;

const LOGIN_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 180_000;
// The Wi-Fi module of a thermostat can take nothing in for about 30 s while it
// saves power (reported), so a command and its answer can take that long.
const ACK_TIMEOUT_MS = 40_000;
// An answer that comes after the wait still counts; later than this the number
// may be one of the vendor gateway's.
const LATE_ACK_MS = 60_000;
// For connecting, and again for the answer to the login: a thermostat gives up
// on its login after a few seconds, a working gateway needs a fraction of one.
const UPSTREAM_TIMEOUT_MS = 3_000;
// Short enough that relay returns soon after the internet is back; one TLS
// connect per minute while it is down is negligible.
const UPSTREAM_RETRY_MS = 60_000;
// After the vendor gateway fell silent in the middle of a connection: it may
// accept a login and fall silent again, and every return to the relay costs the
// thermostat a reconnect.
const SILENT_RETRY_MS = 300_000;
const FIRST_SEQUENCE = 101;
const HISTORY_SIZE = 300;
const RAW_LOG_BYTES = 256;

// Cipher suites the thermostats are known to accept come first.
const CIPHERS = ['AES256-SHA256', 'AES128-SHA256', 'AES256-SHA', 'AES128-SHA', tls.DEFAULT_CIPHERS].join(':');

class Link {
	/**
	 * @param {import('node:tls').TLSSocket} socket thermostat socket
	 * @param {string} who description for logs
	 */
	constructor(socket, who) {
		this.socket = socket;
		this.who = who;
		/** @type {string|null} */
		this.serial = null;
		/** @type {any} device handler, known after the login */
		this.handler = null;
		/** @type {Record<string, any>} handler-specific data */
		this.data = {};
		/** @type {import('node:tls').TLSSocket|null} */
		this.upstream = null;
		this.reader = new FrameReader();
		this.downReader = new FrameReader();
		this.downParsing = true;
		this.raw = false;
		this.answering = false;
		this.closed = false;
		/** own commands without an answer yet @type {Map<number, {at: number, done: () => Record<string, any>}>} */
		this.sent = new Map();
		/** @type {Map<number, {resolve: Function, reject: Function}>} */
		this.pending = new Map();
		/** @type {Promise<any>} */
		this.lock = Promise.resolve();
		/** @type {Buffer|null} */
		this.login = null;
		/** @type {Buffer[]} */
		this.queued = [];
		this.timers = [];
		/** messages the vendor gateway has not answered yet @type {InstanceType<typeof Message>[]} */
		this.unanswered = [];
		/** @type {any} */
		this.answerTimer = null;
		this.since = Date.now();
		this.lastReceived = Date.now();
		/** why the connection ended, for the log */
		this.reason = '';
	}
}

class LocalGateway extends EventEmitter {
	/**
	 * @param {object} opts options
	 * @param {'relay'|'local'} opts.mode gateway mode
	 * @param {string} opts.cert PEM certificate
	 * @param {string} opts.key PEM key
	 * @param {number} opts.listenPort port to listen on
	 * @param {string} [opts.listenHost] address to listen on
	 * @param {string} [opts.upstreamHost] hostname of the vendor's device gateway
	 * @param {number} [opts.upstreamPort] port of the vendor's device gateway
	 * @param {string} [opts.upstreamIp] fixed IP of the vendor's device gateway
	 * @param {string} [opts.upstreamPin] SHA-256 fingerprint (hex) of the vendor's certificate
	 * @param {string[]} [opts.dnsServers] public DNS servers to resolve upstreamHost
	 * @param {Map<string, import('./handler-wg4').Profile>} [opts.profiles] recorded WG4 profiles by serial
	 * @param {Set<string>} [opts.allowedSerials] serials that may connect (empty = all)
	 * @param {object} [opts.timeouts] override timeouts (tests)
	 * @param {string} [opts.cachedUpstreamIp] last address that worked (fallback)
	 * @param {boolean} [opts.allowLocalUpstream] allow an upstream address on this machine (tests)
	 * @param {any} [opts.timerHost] owner of the timers (the adapter); Node's timers without
	 */
	constructor(opts) {
		super();
		this.timers = createTimers(opts.timerHost);
		this.mode = opts.mode === 'local' ? 'local' : 'relay';
		this.cert = opts.cert;
		this.key = opts.key;
		this.listenPort = opts.listenPort;
		this.listenHost = opts.listenHost || '0.0.0.0';
		this.profiles = opts.profiles || new Map();
		this.allowedSerials = opts.allowedSerials || new Set();
		this.timeouts = {
			login: LOGIN_TIMEOUT_MS,
			idle: IDLE_TIMEOUT_MS,
			ack: ACK_TIMEOUT_MS,
			lateAck: LATE_ACK_MS,
			upstream: UPSTREAM_TIMEOUT_MS,
			retry: UPSTREAM_RETRY_MS,
			silentRetry: SILENT_RETRY_MS,
			answer: 0, // 0 = that of the thermostat series
			...(opts.timeouts || {}),
		};

		this.vendor = new VendorGateway({
			host: opts.upstreamHost,
			port: opts.upstreamPort || opts.listenPort,
			ip: opts.upstreamIp,
			pin: opts.upstreamPin,
			dnsServers: opts.dnsServers,
			cachedIp: opts.cachedUpstreamIp,
			allowLocal: opts.allowLocalUpstream,
			timeoutMs: this.timeouts.upstream,
			ciphers: CIPHERS,
			timers: this.timers,
		});
		this.vendor.on('log', (level, text) => this._event(text, level));
		this.vendor.on('status', status => this.emit('upstream', status));
		this.vendor.on('resolved', ip => this.emit('resolved', ip));
		this.vendor.on('pin', fp => this.emit('pin', fp));
		this.links = new Map();
		/** serial -> until when its logins are answered locally at once @type {Map<string, number>} */
		this.vendorAvoidUntil = new Map();
		this.allLinks = new Set();
		this.sequence = FIRST_SEQUENCE - 1;
		this.history = [];
		this.server = null;
		/** device handlers, tried in this order on login */
		/** @type {any[]} */
		this.handlers = [new Wg4Handler(this), new Wd5Handler(this)];
	}

	// ------------------------------------------------------------------------
	// Lifecycle
	// ------------------------------------------------------------------------

	/** @returns {Promise<void>} resolves when listening */
	start() {
		if (this.server) {
			return Promise.resolve();
		}
		const server = tls.createServer(
			{
				cert: this.cert,
				key: this.key,
				minVersion: 'TLSv1.2',
				ciphers: CIPHERS,
				handshakeTimeout: this.timeouts.login,
			},
			socket => this._accept(socket),
		);
		server.on('connection', raw => {
			this._event(
				`TCP connection from ${String(raw.remoteAddress).replace(/^::ffff:/, '')}:${raw.remotePort}, starting TLS handshake`,
				'info',
			);
		});
		server.on('tlsClientError', (err, socket) => {
			this._event(
				`The TLS handshake with ${String(socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '')} failed: ${err?.message || err}`,
				'info',
			);
		});
		return new Promise((resolve, reject) => {
			const onError = err => {
				server.removeListener('listening', onListening);
				reject(new Error(`Unable to listen on port ${this.listenPort}: ${err?.message || err}`));
			};
			const onListening = () => {
				server.removeListener('error', onError);
				server.on('error', err => this._event(`Gateway server error: ${err?.message || err}`, 'warn'));
				this.server = server;
				this._event(`The gateway listens on port ${this.port} (${this.mode} mode)`, 'info');
				resolve();
			};
			server.once('error', onError);
			server.once('listening', onListening);
			server.listen(this.listenPort, this.listenHost);
		});
	}

	/** @returns {number|null} port while listening */
	get port() {
		const addr = this.server?.address();
		return addr && typeof addr === 'object' ? addr.port : null;
	}

	/** @returns {Promise<void>} resolves when stopped */
	async stop() {
		const server = this.server;
		this.server = null;
		for (const link of [...this.allLinks]) {
			this._close(link, 'the gateway stops');
		}
		if (server) {
			await /** @type {Promise<void>} */ (
				new Promise(resolve => {
					const t = this.timers.setTimeout(resolve, 5000);
					server.close(() => {
						this.timers.clearTimeout(t);
						resolve();
					});
				})
			);
		}
	}

	/** @returns {string|null} status of the vendor gateway (connected / unreachable / untrusted) */
	get upstreamStatus() {
		return this.vendor.status;
	}

	/** @returns {string|null} SHA-256 fingerprint of the vendor gateway's certificate */
	get upstreamFingerprint() {
		return this.vendor.fingerprint;
	}

	/** @returns {string[]} connected serials */
	get connected() {
		return [...this.links.keys()];
	}

	/**
	 * @param {string} serial serial number
	 * @returns {boolean} connected and state known (commands possible)
	 */
	canCommand(serial) {
		const link = this.links.get(serial);
		return !!link && !link.closed && !link.raw && !!link.handler && link.handler.canCommand(link);
	}

	/**
	 * @param {string} serial serial number
	 * @returns {{variant: string, timeZoneSec: number|null}|null} info about a connected thermostat
	 */
	info(serial) {
		const link = this.links.get(serial);
		if (!link || !link.handler) {
			return null;
		}
		return { variant: link.handler.name, timeZoneSec: link.handler.timeZoneSec(link) };
	}

	/**
	 * @param {string} serial serial number
	 * @returns {boolean} relayed to the vendor's gateway
	 */
	isRelayed(serial) {
		const link = this.links.get(serial);
		return !!link && !!link.upstream && !link.answering;
	}

	// ------------------------------------------------------------------------
	// Commands
	// ------------------------------------------------------------------------

	/**
	 * Send a change to a thermostat and wait for its confirmation. The device
	 * handler builds the message. Never queued for later: a setpoint applied
	 * hours late does more harm than an error.
	 *
	 * @param {string} serial serial number
	 * @param {{mode?: number, tempC?: number|null, end?: Date|null, vacation?: object, schedule?: Array<any>}} change change
	 * @returns {Promise<void>} resolves when acknowledged
	 */
	apply(serial, change) {
		const link = this.links.get(serial);
		if (!link) {
			return Promise.reject(new Error('The thermostat is not connected to the local gateway.'));
		}
		const run = async () => {
			if (link.closed) {
				throw new Error('The thermostat disconnected from the local gateway.');
			}
			if (link.raw || !link.handler) {
				throw new Error('The protocol of this thermostat is not understood (pass-through only).');
			}
			const cmd = link.handler.command(link, change);
			await this._sendCommand(link, cmd);
		};
		const p = link.lock.then(run, run);
		link.lock = p.catch(() => {});
		return p;
	}

	/**
	 * Make a thermostat connect again, e.g. to get its full upload. Commands
	 * that are already waiting are sent first.
	 *
	 * @param {string} serial serial number
	 * @param {string} reason why, for the log
	 */
	reconnect(serial, reason) {
		const link = this.links.get(serial);
		if (link) {
			link.lock = link.lock.then(() => this._close(link, reason));
		}
	}

	/**
	 * WG4: regulation mode with optional setpoint of a hold.
	 *
	 * @param {string} serial serial number
	 * @param {number} mode regulation mode
	 * @param {number|null} [tempC] setpoint in °C
	 * @returns {Promise<void>} resolves when acknowledged
	 */
	setMode(serial, mode, tempC = null) {
		return this.apply(serial, { mode, tempC });
	}

	/**
	 * WD5: mode with optional setpoint and end time.
	 *
	 * @param {string} serial serial number
	 * @param {{mode?: number, tempC?: number, end?: Date|null, vacation?: object, schedule?: Array<any>}} change change
	 * @returns {Promise<void>} resolves when acknowledged
	 */
	setModeWd5(serial, change) {
		const link = this.links.get(serial);
		if (!link || link.handler?.name !== 'wd5') {
			return Promise.reject(new Error('The WD5 thermostat is not connected to the local gateway.'));
		}
		return this.apply(serial, change);
	}

	/**
	 * WD5: replace the weekly schedule.
	 *
	 * @param {string} serial serial number
	 * @param {Array<{day: number, events: Array<{time: string, temperature: number, active: boolean, nextDay: boolean}>}>} schedule all days
	 * @returns {Promise<void>} resolves when acknowledged
	 */
	setScheduleWd5(serial, schedule) {
		return this.setModeWd5(serial, { schedule });
	}

	/**
	 * @param {Link} link link
	 * @param {{build: (seq: number) => Buffer, done: () => Record<string, any>}} cmd command of the handler
	 * @returns {Promise<void>} resolves when acknowledged
	 */
	_sendCommand(link, { build, done }) {
		this.sequence += 1;
		const seq = this.sequence;
		link.sent.set(seq, { at: Date.now(), done });
		this._event(`Sending command ${seq} to thermostat ${link.serial}`);
		return /** @type {Promise<void>} */ (
			new Promise((resolve, reject) => {
				const timer = this.timers.setTimeout(() => {
					link.pending.delete(seq);
					this._event(`Thermostat ${link.serial} did not answer command ${seq}`);
					reject(new Error('The thermostat did not acknowledge the command.'));
				}, this.timeouts.ack);
				link.pending.set(seq, {
					resolve: ok => {
						this.timers.clearTimeout(timer);
						link.pending.delete(seq);
						if (ok) {
							this._event(`Thermostat ${link.serial} acknowledged command ${seq}`);
							resolve();
						} else {
							this._event(`Thermostat ${link.serial} refused command ${seq}`);
							reject(new Error('The thermostat refused the command.'));
						}
					},
					reject: err => {
						this.timers.clearTimeout(timer);
						link.pending.delete(seq);
						reject(err);
					},
				});
				try {
					link.socket.write(encodeFrame(build(seq)));
				} catch (e) {
					link.pending.get(seq)?.reject(e);
				}
			})
		);
	}

	// ------------------------------------------------------------------------
	// Connection handling
	// ------------------------------------------------------------------------

	_accept(socket) {
		const who = String(socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
		const link = new Link(socket, who);
		this.allLinks.add(link);
		const cipher = socket.getCipher?.();
		const sni = socket.servername || '-';
		this._event(
			`Connection from ${who}, secured with ${socket.getProtocol?.() || '?'} (${cipher?.name || '?'}), SNI=${sni}`,
			'info',
		);

		const loginTimer = this.timers.setTimeout(() => {
			if (!link.serial && !link.raw) {
				this._event(`Closing the connection of ${who}: no login within ${this.timeouts.login / 1000}s`);
				this._close(link, 'no login');
			}
		}, this.timeouts.login);
		link.timers.push(loginTimer);

		socket.setTimeout(this.timeouts.idle);
		socket.on('timeout', () => {
			this._event(`Closing the connection of ${this._name(link)}: it went quiet`);
			this._close(link, 'nothing received from the thermostat any more');
		});
		socket.on('error', err => {
			link.reason ||= `network error: ${err?.message || err}`;
			this._event(`Connection error of ${this._name(link)}: ${err?.message || err}`);
		});
		socket.on('end', () => (link.reason ||= 'the thermostat closed the connection'));
		socket.on('close', () => this._disconnected(link));
		socket.on('data', chunk => {
			try {
				this._onThermostatData(link, chunk);
			} catch (e) {
				this._event(`Closing the connection of ${this._name(link)}: ${e?.message || e}`);
				this._close(link, String(e?.message || e));
			}
		});
	}

	_name(link) {
		return link.serial ? `thermostat ${link.serial}` : link.who;
	}

	_onThermostatData(link, chunk) {
		if (link.closed) {
			return;
		}
		link.lastReceived = Date.now();
		if (link.raw) {
			this._rawLog('thermostat -> gateway', link, chunk);
			if (link.upstream) {
				link.upstream.write(chunk);
			}
			return;
		}

		let bodies;
		try {
			bodies = link.reader.push(chunk);
		} catch (e) {
			this._unknownProtocol(link, e, []);
			return;
		}

		for (let i = 0; i < bodies.length; i++) {
			if (link.closed) {
				return;
			}
			const body = bodies[i];
			let message;
			try {
				message = Message.parse(body);
			} catch (e) {
				this._unknownProtocol(link, e, bodies.slice(i));
				return;
			}
			if (!link.handler) {
				if (!this._onLogin(link, body, message)) {
					this._unknownProtocol(link, new Error('the first message is not a known login'), bodies.slice(i));
					return;
				}
				continue;
			}
			this._onMessage(link, body, message);
		}
	}

	/**
	 * A message of a logged-in thermostat.
	 *
	 * @param {Link} link link
	 * @param {Buffer} body frame body
	 * @param {InstanceType<typeof Message>} message parsed message
	 */
	_onMessage(link, body, message) {
		const h = link.handler;
		this._log('Thermostat', link, message);
		if (h.detectLogin(message)) {
			throw new Error('A second login on the same connection');
		}
		if (link.answering) {
			if (h.isAnswer(message)) {
				this._acknowledged(link, message);
				return;
			}
			this._observe(link, () => h.observe(link, message));
			const answer = h.answer(link, message);
			if (answer) {
				link.socket.write(answer);
			}
			return;
		}
		if (!link.upstream) {
			link.queued.push(body); // waiting for the vendor gateway
			return;
		}
		if (h.isAnswer(message) && this._acknowledged(link, message)) {
			return; // the vendor gateway never sent this command
		}
		this._observe(link, () => h.observe(link, message));
		link.upstream.write(encodeFrame(body));
		if (h.wantsAnswer(message)) {
			this._awaitVendor(link, message);
		}
	}

	/**
	 * The stream does not match the known framing. In relay mode we keep the
	 * thermostat working by passing all bytes through unchanged, and log them.
	 *
	 * @param {Link} link link
	 * @param {Error} err parse error
	 * @param {Buffer[]} bodies frame bodies not handled yet
	 */
	_unknownProtocol(link, err, bodies) {
		if (this.mode !== 'relay' || link.answering) {
			this._event(
				`Closing the connection of ${this._name(link)}: protocol not understood (${err?.message || err})`,
			);
			this._close(link, 'protocol not understood');
			return;
		}
		this._event(
			`The data of ${this._name(link)} does not match the known protocol (${err?.message || err}); ` +
				'switching to pass-through and logging the traffic as hex',
			'warn',
		);
		this.emit('unknownProtocol', { who: link.who, serial: link.serial, error: String(err?.message || err) });
		link.raw = true;
		this._vendorAlive(link); // its answers cannot be recognised from here on
		// Everything received but not forwarded yet, in the original order.
		const pendingBytes = Buffer.concat([
			...(link.queued || []).map(b => encodeFrame(b)),
			...bodies.map(b => encodeFrame(b)),
			link.reader.buffer,
		]);
		link.queued = [];
		link.reader = new FrameReader();
		if (pendingBytes.length) {
			this._rawLog('thermostat -> gateway', link, pendingBytes);
		}
		const forward = () => {
			if (pendingBytes.length && link.upstream) {
				link.upstream.write(pendingBytes);
			}
		};
		if (link.upstream) {
			forward();
		} else {
			link.socket.pause();
			this.vendor
				.open()
				.then(up => {
					if (!up) {
						this._event(`Closing ${this._name(link)}: vendor gateway not available for pass-through`);
						this._close(link, 'vendor gateway not available for pass-through');
						return;
					}
					this._attachUpstream(link, up);
					forward();
					link.socket.resume();
				})
				.catch(() => this._close(link));
		}
	}

	/**
	 * First message of a connection: find the handler whose login it is.
	 *
	 * @param {Link} link link
	 * @param {Buffer} body frame body
	 * @param {InstanceType<typeof Message>} message parsed message
	 * @returns {boolean} a known login
	 */
	_onLogin(link, body, message) {
		/** @type {typeof this.handlers[number] | null} */
		let handler = null;
		/** @type {ReturnType<typeof this.handlers[number]['detectLogin']>} */
		let info = null;
		for (const h of this.handlers) {
			info = h.detectLogin(message);
			if (info) {
				handler = h;
				break;
			}
		}
		if (!handler || !info) {
			return false;
		}
		const serial = info.serial;
		link.handler = handler;
		link.serial = serial;
		link.login = body;
		link.queued = [];
		handler.initLink(link);
		this._event(`${info.text} from ${link.who}`, 'info');
		if (info.fields) {
			this._emitState(serial, info.fields);
		}
		if (this.allowedSerials.size && !this.allowedSerials.has(serial)) {
			if (this.mode === 'local') {
				this._event(`Refusing thermostat ${serial}: it is not on the account`, 'warn');
				this._close(link, 'not on the account');
				return true;
			}
			// Relay never blocks a thermostat: the serial in the login may be
			// formatted differently from the one the cloud reports.
			this._event(
				`Thermostat ${serial} is not among the known serials (${[...this.allowedSerials].join(', ')}); relaying anyway`,
				'warn',
			);
		}

		if (this.mode === 'local') {
			this._startAnswering(link, false);
			return true;
		}
		// The vendor gateway failed a moment ago: waiting for it again would only
		// make the thermostat give up. It is retried in the background.
		if (Date.now() < (this.vendorAvoidUntil.get(serial) || 0) && handler.canAnswer(link)) {
			this._startAnswering(link, true);
			return true;
		}

		link.socket.pause();
		this.vendor
			.open(encodeFrame(body))
			.then(up => {
				if (link.closed) {
					up?.destroy();
					return;
				}
				if (!up) {
					// Keep the thermostat under control while the vendor gateway is away.
					this.vendorAvoidUntil.set(serial, Date.now() + this.timeouts.retry);
					this._startAnswering(link, true);
					return;
				}
				this.vendorAvoidUntil.delete(serial);
				this._attachUpstream(link, up);
				this._connected(link);
				this._flushQueued(link);
			})
			.catch(e => {
				this._event(`Relay setup failed for ${serial}: ${e?.message || e}`);
				this._close(link, 'relay setup failed');
			})
			.finally(() => {
				if (!link.closed) {
					link.socket.resume();
				}
			});
		return true;
	}

	/**
	 * Answer the thermostat locally (local mode, or relay without the vendor gateway).
	 *
	 * @param {Link} link link
	 * @param {boolean} retryUpstream relay mode: try the vendor gateway again
	 */
	_startAnswering(link, retryUpstream) {
		const frames = link.handler.startAnswering(link);
		if (!frames) {
			this._close(link, 'it cannot be answered locally');
			return;
		}
		link.answering = true;
		link.socket.write(frames);
		this._connected(link);
		this._flushQueued(link);
		if (retryUpstream) {
			this._retryUpstream(link);
		}
	}

	_flushQueued(link) {
		for (const queued of link.queued.splice(0)) {
			this._onThermostatData(link, encodeFrame(queued));
		}
	}

	/**
	 * While a thermostat that should be relayed is answered locally, try the
	 * vendor gateway regularly and reconnect the thermostat once it works
	 * again (it is relayed then).
	 *
	 * @param {Link} link link
	 */
	_retryUpstream(link) {
		const timer = this.timers.setInterval(() => {
			// A timer may fire a little early; that must not cost another round.
			if (Date.now() + 50 >= (this.vendorAvoidUntil.get(link.serial || '') || 0)) {
				this._tryUpstreamAgain(link).catch(() => {});
			}
		}, this.timeouts.retry);
		link.timers.push(timer);
	}

	/**
	 * Note a relayed message the vendor gateway has to answer.
	 *
	 * @param {Link} link link
	 * @param {InstanceType<typeof Message>} message message of the thermostat
	 */
	_awaitVendor(link, message) {
		link.unanswered.push(message);
		link.answerTimer ??= this.timers.setTimeout(() => {
			link.answerTimer = null;
			this._vendorSilent(link);
		}, this.timeouts.answer || link.handler.answerTimeoutMs);
	}

	/**
	 * The vendor gateway sent something. Anything counts, not only the matching
	 * answer: a working relay must never be given up by mistake.
	 *
	 * @param {Link} link link
	 */
	_vendorAlive(link) {
		link.unanswered = [];
		this.timers.clearTimeout(link.answerTimer);
		link.answerTimer = null;
	}

	/**
	 * The vendor gateway no longer answers although its connection looks open.
	 * The thermostat would give up on the connection soon and stay offline until
	 * it connects again, so it is answered locally on the same connection.
	 *
	 * @param {Link} link link
	 */
	_vendorSilent(link) {
		const up = link.upstream;
		if (link.closed || link.raw || link.answering || !up) {
			return;
		}
		const messages = link.unanswered;
		link.unanswered = [];
		if (!link.handler.canAnswer(link)) {
			this._event(`The vendor gateway does not answer ${this._name(link)}; it cannot be answered locally yet`);
			return;
		}
		this.vendorAvoidUntil.set(link.serial || '', Date.now() + this.timeouts.silentRetry);
		this.vendor.failed();
		if (!link.downParsing || link.downReader.buffer.length) {
			// The thermostat holds half a frame, nothing can be sent after it.
			this._close(link, 'the vendor gateway fell silent within a message');
			return;
		}
		link.upstream = null;
		up.destroy();
		link.answering = true;
		this._event(`The vendor gateway does not answer ${this._name(link)} any more; answering it locally`, 'info');
		for (const message of messages) {
			const answer = link.handler.answer(link, message);
			if (answer) {
				link.socket.write(answer);
			}
		}
		this._emitState(link.serial, { online: true, relayed: false });
		this._retryUpstream(link);
	}

	/**
	 * One attempt of `_retryUpstream`. A command waiting for its acknowledgement
	 * is never cut off by the reconnect; the next attempt follows a minute later.
	 *
	 * @param {Link} link link
	 * @returns {Promise<boolean>} the thermostat was disconnected to be relayed
	 */
	async _tryUpstreamAgain(link) {
		if (link.closed || link.pending.size) {
			return false;
		}
		// Only a gateway that answers the login is worth the reconnect.
		const up = await this.vendor.open(encodeFrame(link.login || Buffer.alloc(0)));
		if (!up) {
			return false;
		}
		up.destroy();
		if (link.closed || link.pending.size) {
			return false;
		}
		this._event(`The vendor gateway can be used again; reconnecting thermostat ${link.serial}`, 'info');
		this.vendorAvoidUntil.delete(link.serial || '');
		this._close(link, 'reconnecting to return to the relay');
		return true;
	}

	_attachUpstream(link, up) {
		link.upstream = up;
		up.on('data', chunk => {
			if (link.upstream === up) {
				this._onUpstreamData(link, chunk);
			}
		});
		up.on('error', err =>
			this._event(`Vendor gateway connection error (${this._name(link)}): ${err?.message || err}`),
		);
		up.on('close', () => {
			if (!link.closed && link.upstream === up) {
				this._event(`The vendor gateway closed the connection of ${this._name(link)}`);
				this._close(link, 'the vendor gateway closed the connection');
			}
		});
		up.resume(); // open() leaves it paused after the answer to the login
	}

	_onUpstreamData(link, chunk) {
		if (link.closed) {
			return;
		}
		this._vendorAlive(link);
		// Byte-exact forwarding first; what follows only looks at the data.
		link.socket.write(chunk);
		if (link.raw) {
			this._rawLog('vendor -> thermostat', link, chunk);
			return;
		}
		if (!link.downParsing || !link.handler) {
			return;
		}
		let bodies;
		try {
			bodies = link.downReader.push(chunk);
		} catch (e) {
			link.downParsing = false;
			this._event(`The vendor gateway sent ${this._name(link)} data that is not understood: ${e?.message || e}`);
			return;
		}
		for (const body of bodies) {
			let message;
			try {
				message = Message.parse(body);
			} catch {
				this._event(
					`The vendor gateway sent ${this._name(link)} a message of ${body.length} bytes that is not understood`,
				);
				continue;
			}
			this._log('Vendor gateway', link, message);
			this._observe(link, () => link.handler.observeVendor(link, encodeFrame(body), message));
		}
	}

	/**
	 * Let the handler decode a message. Decoding must never break a working
	 * connection: a message that does not match the known layout is only logged.
	 *
	 * @param {Link} link link
	 * @param {() => Record<string, any>} decode decoder
	 */
	_observe(link, decode) {
		try {
			const fields = decode();
			if (fields && Object.keys(fields).length) {
				this._emitState(link.serial, fields);
			}
		} catch (e) {
			this._event(`A message of ${this._name(link)} could not be decoded: ${e?.message || e}`);
		}
	}

	_acknowledged(link, message) {
		const seq = message.varint(FIELD_SEQUENCE);
		const sent = seq === null ? undefined : link.sent.get(seq);
		if (!sent) {
			return false;
		}
		link.sent.delete(seq);
		const waited = Date.now() - sent.at;
		if (waited > this.timeouts.lateAck) {
			return false;
		}
		const ok = message.varint(FIELD_ACKNOWLEDGED) === 1;
		if (ok) {
			// Also for a late answer: the thermostat has taken the change over.
			this._observe(link, sent.done);
		}
		const waiting = link.pending.get(seq);
		if (waiting) {
			waiting.resolve(ok);
		} else {
			this._event(`Thermostat ${link.serial} answered command ${seq} late, after ${Math.round(waited / 1000)} s`);
		}
		return true;
	}

	_emitState(serial, fields) {
		try {
			this.emit('state', serial, fields);
		} catch {
			// listeners must not break a connection
		}
	}

	_connected(link) {
		const previous = this.links.get(link.serial);
		this.links.set(link.serial, link);
		if (previous && previous !== link) {
			this._close(previous, 'it connected again');
		}
		const relayed = !!link.upstream && !link.answering;
		this._event(
			`Thermostat ${link.serial} is connected; it is ${relayed ? 'relayed to the vendor gateway' : 'answered locally'}`,
			'info',
		);
		this._emitState(link.serial, { online: true, relayed });
	}

	_disconnected(link) {
		this._close(link, 'the connection was closed');
		this.allLinks.delete(link);
		if (link.serial && this.links.get(link.serial) === link) {
			this.links.delete(link.serial);
			const minutes = Math.round((Date.now() - link.since) / 60_000);
			const quiet = Math.round((Date.now() - link.lastReceived) / 1000);
			this._event(
				`Thermostat ${link.serial} is offline: ${link.reason} ` +
					`(connected for ${minutes} min, last message ${quiet} s ago)`,
				'info',
			);
			this._emitState(link.serial, { online: false, relayed: false });
		}
	}

	/**
	 * @param {Link} link link
	 * @param {string} [reason] why, for the log; the first one counts
	 */
	_close(link, reason = 'the connection failed') {
		if (link.closed) {
			return;
		}
		link.closed = true;
		link.reason ||= reason;
		this.timers.clearTimeout(link.answerTimer);
		for (const t of link.timers) {
			this.timers.clearTimeout(t);
			this.timers.clearInterval(t);
		}
		for (const p of [...link.pending.values()]) {
			p.reject(new Error('The thermostat disconnected'));
		}
		try {
			link.socket.destroy();
		} catch {
			// ignore
		}
		if (link.upstream) {
			try {
				link.upstream.destroy();
			} catch {
				// ignore
			}
		}
	}

	// ------------------------------------------------------------------------
	// Logging
	// ------------------------------------------------------------------------

	_log(sender, link, message) {
		this._event(`${sender} (thermostat ${link.serial}): ${link.handler.describe(message)}`);
	}

	_rawLog(direction, link, chunk) {
		const shown = chunk.subarray(0, RAW_LOG_BYTES).toString('hex');
		const more = chunk.length > RAW_LOG_BYTES ? '…' : '';
		this._event(`RAW ${direction} (${this._name(link)}) ${chunk.length} bytes: ${shown}${more}`);
	}

	_event(text, level = 'debug') {
		const line = `${new Date().toISOString()} ${text}`;
		this.history.push(line);
		if (this.history.length > HISTORY_SIZE) {
			this.history.splice(0, this.history.length - HISTORY_SIZE);
		}
		this.emit('log', level, text);
	}
}

module.exports = { LocalGateway, UPSTREAM_STATUS };
