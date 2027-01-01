'use strict';

// ============================================================================
// schlueter-thermostat
// Cloud-only adapter for OJ Microline / Schlüter OWD5/OCD5
//
// Object hierarchy  (folder → folder → folder → device → channel → state):
// groups                        (folder)
//   .<GroupId>                  (folder, name = GroupName)
//     .thermostats              (folder)
//       .<ThermostatId>         (device, name = ThermostatName)
//          .temperature         (channel)  → room, floor
//          .setpoint            (channel)  → manual, comfort
//          .regulationMode      (state, read-only)
//          .endTime             (channel)  → comfort, boost
//          .vacation            (channel)  → enabled, begin, end, temperature
//          .schedule            (channel)  → day<N> (folder) → event<N> (folder)
//          .energy              (channel)  → count, value0 …
//          .apply               (channel)  → <mode> (folder) → states
//
// Robustness:
// - Poll interval min 10s, clamp to Node max timer
// - If poll fails, info.connection = false
// - Fallback polling: on connection error or all devices offline,
//   interval doubles up to 1h, then falls back to 12:00/00:00 schedule.
//   Resets to base interval when any device comes back online.
// - Warn once when thermostat turns offline
// - Block ALL writes unless thermostat is online
// - Apply-only concept: only pressing apply.*.apply sends data
// - Time handling:
//   - Incoming EndTimes from cloud -> displayed as thermostat-local no-Z using TimeZone (sec)
//   - Outgoing EndTimes for comfort/boost -> sent as thermostat-local no-Z using TimeZone (sec)
// ============================================================================

const { setTimeout: delay } = require('node:timers/promises');
const utils = require('@iobroker/adapter-core');
const { OJClient } = require('./lib/oj-client');
const { CloudPush, applyPushMessage } = require('./lib/cloud-push');
const { safeId } = require('./lib/util');

const {
	ensureContainer,
	ensureGroupObjects,
	ensureThermostatObjects,
	ensureApplyObjects,
	removeMovedStates,
} = require('./lib/objects');
const { toThermostatLocalNoZFromAny } = require('./lib/time');
const {
	writeThermostatStates,
	prefillApplyNonDestructive,
	writeScheduleStates,
	writeEnergyStates,
} = require('./lib/writers');
const { createApplyRouter } = require('./lib/apply-handlers');
const { getThermostatOptions } = require('./lib/web-components');
const { getAdapterHelp } = require('./lib/help');
const health = require('./lib/health');
const stateUsages = require('./lib/stateUsages');
const { SchlueterDeviceManagement } = require('./lib/device-manager');
const { sendNotification } = require('./lib/notificationManager');
const { raiseSystemNotification } = require('./lib/systemNotification');
const { LocalManager } = require('./lib/local-manager');
const { ActiveSetpoint } = require('./lib/active-setpoint');
const { OfflineNotice } = require('./lib/offline-notice');
const { migrateNative } = require('./lib/config-migration');

const BACKOFF_MAX_MS = 3600000; // 1 hour maximum backoff before switching to fixed schedule
/** Live updates: collect changes that arrive together, and the shortest time between two polls. */
const PUSH_POLL_DELAY_MS = 2_000;
const PUSH_POLL_GAP_MS = 10_000;

class SchlueterThermostat extends utils.Adapter {
	constructor(options) {
		super({ ...options, name: 'schlueter-thermostat' });

		// Keep original adapter-core methods (avoid wrapper recursion)
		this._origSetObjectNotExistsAsync = this.setObjectNotExistsAsync.bind(this);
		this._origSetObjectAsync = this.setObject.bind(this);
		this._origGetObjectAsync = this.getObjectAsync.bind(this);
		this._origSetState = this.setState.bind(this);

		this.client = null;
		/** local device gateway (beta) */
		this.local = null;
		/** keeps setpoint.active in line with the regulation mode */
		this.activeSetpoint = new ActiveSetpoint(this);
		const messageListenersBeforeDm = this.rawListeners('message');
		this.deviceManagement = new SchlueterDeviceManagement(this);
		this._detachDmMessageListeners(messageListenersBeforeDm);

		/** ThermostatId -> SerialNumber */
		this.thermostatSerial = {};
		/** ThermostatId -> GroupId */
		this.thermostatGroup = {};
		/** ThermostatId -> ThermostatName */
		this.thermostatNameCache = {};
		/** devices checked for states at their old place */
		this.movedStatesChecked = new Set();
		/** ThermostatId -> TimeZone seconds (e.g. 3600 / 7200) */
		this.thermostatTimeZoneSec = {};

		/** GroupId -> GroupName */
		this.groupNameCache = {};

		/** ThermostatId -> last known online */
		this.lastOnline = {};
		/** When to report a thermostat as offline / online */
		this.offlineNotice = new OfflineNotice();
		/** CloudOffline */
		this.pollFailCount = 0;
		this.POLL_FAIL_THRESHOLD = 3;
		this.warnedNoCloud = false;

		this.pollTimer = null;
		this.unloading = false;
		this.pollInFlight = false;
		this.pollPromise = null;
		/** Live updates of the cloud (lib/cloud-push.js) @type {InstanceType<typeof CloudPush>|null} */
		this.push = null;
		this.pushPollTimer = null;
		this.lastPollStart = 0;

		/** Fallback polling: base interval from config */
		this.baseIntervalMs = 0;
		/** Fallback polling: current (possibly increased) interval */
		this.currentIntervalMs = 0;
		/** Fallback polling: true when backoff exceeded 1h, polling at 12:00/00:00 */
		this.inFixedSchedule = false;
		/** Fallback polling: any thermostat online during current poll? */
		this._anyOnlineThisPoll = false;
		/** Fallback polling: any thermostat present during current poll? */
		this._hadThermostatsThisPoll = false;
		/** Conditions for the answer to getHealth (lib/health.js), set and reset by the start, the login and the poll */
		this._health = { credentialsMissing: false, loginRejected: false, localStartFailed: false };

		this.applyRouter = createApplyRouter(this);

		this.on('ready', this.onReady.bind(this));
		this.on('message', this.onMessage.bind(this));
		this.on('stateChange', this.onStateChange.bind(this));
		this.on('unload', this.onUnload.bind(this));
	}

	// ============================================================================
	// Helpers (safe DB calls)
	// ============================================================================

	_isConnClosed(err) {
		return String(err?.message || err).includes('Connection is closed');
	}

	async safeSetObjectNotExists(id, obj) {
		try {
			await this._origSetObjectNotExistsAsync(id, obj);
		} catch (e) {
			if (this.unloading || this._isConnClosed(e)) {
				return;
			}
			throw e;
		}
	}

	_isCommError(err) {
		const msg = String(err?.message || err).toLowerCase();

		// typical network / transport errors
		if (
			msg.includes('econnrefused') ||
			msg.includes('econnreset') ||
			msg.includes('etimedout') ||
			msg.includes('timeout') ||
			msg.includes('enotfound') ||
			msg.includes('eai_again') ||
			msg.includes('socket hang up') ||
			msg.includes('network') ||
			msg.includes('getaddrinfo') ||
			msg.includes('connection') ||
			msg.includes('unable to connect')
		) {
			return true;
		}

		// if OJClient errors carry HTTP status codes
		const status = err?.statusCode ?? err?.status ?? err?.response?.status;
		if (Number.isFinite(status)) {
			// 5xx = server unreachable, 401/403 = auth broken (connection unusable)
			if (status >= 500) {
				return true;
			}
			if (status === 401 || status === 403) {
				return true;
			}
		}

		return false;
	}

	async safeSetObject(id, obj) {
		try {
			await this._origSetObjectAsync(id, obj);
		} catch (e) {
			if (this.unloading || this._isConnClosed(e)) {
				return;
			}
			throw e;
		}
	}

	safeSetState(id, val, ack = true) {
		try {
			this._origSetState(id, val, ack);
		} catch (e) {
			if (this.unloading || this._isConnClosed(e)) {
				return;
			}
			throw e;
		}
	}

	async safeGetObject(id) {
		try {
			return await this._origGetObjectAsync(id);
		} catch (e) {
			if (this.unloading || this._isConnClosed(e)) {
				return null;
			}
			throw e;
		}
	}

	async safeDelObject(id, options = {}) {
		try {
			await this.delObjectAsync(id, options);
		} catch (e) {
			if (this.unloading || this._isConnClosed(e)) {
				return;
			}

			const msg = String(e?.message || e);
			if (msg.includes('not exist') || msg.includes('Not exists') || msg.includes('does not exist')) {
				return;
			}
			throw e;
		}
	}

	// ============================================================================
	// Small helpers
	// ============================================================================

	_getTzSecFromThermostat(thermostatId, t) {
		const cached = this.thermostatTimeZoneSec[thermostatId];
		if (Number.isFinite(cached)) {
			return cached;
		}

		const parsed = Number(t?.TimeZone);
		if (Number.isFinite(parsed)) {
			return parsed;
		}

		return 0;
	}

	async _getSerialFromObject(groupId, thermostatId) {
		const oid = `groups.${safeId(groupId)}.thermostats.${safeId(thermostatId)}`;
		const obj = await this.safeGetObject(oid);
		return obj?.native?.serialNumber ? String(obj.native.serialNumber) : '';
	}

	async _isThermostatOnline(groupId, thermostatId) {
		// Prefer cache from poll (exact ThermostatId key, not safeId)
		if (typeof this.lastOnline[thermostatId] === 'boolean') {
			return this.lastOnline[thermostatId];
		}

		// Fallback: read state once
		const devId = `groups.${safeId(groupId)}.thermostats.${safeId(thermostatId)}`;
		try {
			const st = await this.getStateAsync(`${devId}.online`);
			if (st && typeof st.val === 'boolean') {
				return st.val;
			}
		} catch {
			// ignore
		}
		return false;
	}

	// ============================================================================
	// ON READY
	// ============================================================================

	_detachDmMessageListeners(messageListenersBeforeDm) {
		const dmMessageListeners = this.rawListeners('message').filter(
			listener => !messageListenersBeforeDm.includes(listener),
		);
		for (const listener of dmMessageListeners) {
			this.off('message', /** @type {(...args: any[]) => void} */ (listener));
		}
	}

	onMessage(obj) {
		if (!obj) {
			return;
		}
		if (obj.command === 'help') {
			// description of the instance for agents (MCP, common.supportedMessages.help)
			if (obj.callback) {
				this.sendTo(obj.from, obj.command, getAdapterHelp(this.namespace, this.config), obj.callback);
			}
			return;
		}
		if (obj.command === health.COMMAND) {
			// system health of admin (common.supportedMessages.health): conditions only the adapter knows
			if (obj.callback) {
				this.sendTo(obj.from, obj.command, health.collectHealth(this._healthStatus()), obj.callback);
			}
			return;
		}
		if (obj.command === stateUsages.COMMAND) {
			// objects tab "Used in" of admin (common.supportedMessages.stateUsages)
			if (obj.callback) {
				this.sendTo(
					obj.from,
					obj.command,
					stateUsages.collectStateUsages(this.namespace, this.config, obj.message),
					obj.callback,
				);
			}
			return;
		}
		if (obj.command === 'checkLocalDns') {
			this._onCheckLocalDns(obj).catch(e => this.log.warn(`DNS check failed: ${e?.message || e}`));
			return;
		}
		if (obj.command === 'getThermostats') {
			// settings of the web component (selectSendTo)
			getThermostatOptions(this)
				.catch(e => {
					this.log.warn(`Listing thermostats failed: ${e?.message || e}`);
					return [];
				})
				.then(options => obj.callback && this.sendTo(obj.from, obj.command, options, obj.callback));
			return;
		}
		if (!String(obj?.command || '').startsWith('dm:')) {
			// every message with a callback gets an answer, also an unknown command (adapterhelp.md)
			if (obj?.callback) {
				this.sendTo(obj.from, obj.command, { error: `Unknown command: ${obj.command}` }, obj.callback);
			}
			return;
		}
		if (!this.deviceManagement) {
			return;
		}
		this.deviceManagement.handleAdapterMessage(obj);
	}

	/**
	 * The OJ cloud answered a login with an error code (not a network error): the login is rejected.
	 *
	 * @param {unknown} err error of a login or a poll
	 */
	_noteLoginError(err) {
		if (/^OWD5 login failed/.test(err instanceof Error ? err.message : '')) {
			this._health.loginRejected = true;
		}
	}

	/**
	 * The status for the answer to getHealth, with what the local gateway knows.
	 *
	 * @returns {Parameters<typeof health.collectHealth>[0]} status
	 */
	_healthStatus() {
		const local = this.local;
		return {
			...this._health,
			localNoUpstream:
				!!local?.enabled &&
				local.mode === 'relay' &&
				!String(this.config.localUpstreamHost || '').trim() &&
				!String(this.config.localUpstreamIp || '').trim(),
			localNoThermostat: !!local?.enabled && !!local.warnedNoConnection,
			staleDnsClients: local && !local.enabled ? local.staleDnsClients : undefined,
		};
	}

	/**
	 * "Check DNS" button of the local tab: uses the values currently in the form.
	 *
	 * @param {ioBroker.Message} obj message from admin
	 */
	async _onCheckLocalDns(obj) {
		const data = /** @type {any} */ (obj.message) || {};
		const host = String(data.host || this.config.localUpstreamHost || '');
		const port = Math.trunc(Number(data.port)) || Number(this.config.localListenPort) || 9513;
		const manager = this.local || new LocalManager(this);
		const r = await manager.diagnose(host, port);
		if (obj.callback) {
			this.sendTo(obj.from, obj.command, r.ok ? { result: r.text } : { error: r.text }, obj.callback);
		}
	}

	/**
	 * Moves renamed settings (`apiKey`, `localUpstreamPin`) to their new names,
	 * once per instance. The current run uses the migrated values right away;
	 * writing the instance object makes js-controller restart the adapter.
	 */
	async _migrateConfig() {
		const config = /** @type {Record<string, any>} */ (this.config);
		const current = migrateNative(config);
		if (!current.changed) {
			return;
		}
		Object.assign(config, current.native);
		try {
			const id = `system.adapter.${this.namespace}`;
			const obj = await this.getForeignObjectAsync(id);
			if (!obj) {
				return;
			}
			const stored = migrateNative(obj.native);
			if (stored.changed) {
				obj.native = stored.native;
				await this.setForeignObjectAsync(id, obj);
				this.log.info('Settings migrated: apiKey → appKey, localUpstreamPin → localUpstreamFingerprint');
			}
		} catch (e) {
			this.log.warn(`Migrating the settings failed: ${e?.message || e}`);
		}
	}

	async onReady() {
		this.log.info('onReady(): starting adapter');
		this.safeSetState('info.connection', false, true);
		await this._migrateConfig();

		if (!this.config.username || !this.config.password || !this.config.appKey || !this.config.customerId) {
			this.log.error('Missing config (username/password/appKey/customerId).');
			this._health.credentialsMissing = true;
			return;
		}

		// Local gateway (beta) starts first: it must work without the cloud.
		this.local = new LocalManager(this);
		// A thermostat (dis)connected locally: re-plan the next cloud poll, so
		// a lost local connection is covered by the cloud right away.
		this.local.onConnectionChange = () => this._replanPoll();
		try {
			await this.local.start();
		} catch (e) {
			this.log.error(`Local gateway failed to start: ${e?.message || e}`);
			this._health.localStartFailed = true;
		}

		this.client = new OJClient({
			log: this.log,
			baseUrlOwd5: this.config.baseUrlOwd5,
			baseUrlOcd5: this.config.baseUrlOcd5,
			username: this.config.username,
			password: this.config.password,
			apiKey: this.config.appKey,
			customerId: Number(this.config.customerId),
		});

		try {
			this.log.debug('Login: calling OWD5 SignIn');
			await this.client.login();
			this.log.debug('Login successful');
			this.safeSetState('info.connection', true, true);
		} catch (e) {
			this.log.error(`Login failed: ${e?.message || e}`);
			this._noteLoginError(e);
			if (!this.local?.enabled) {
				return;
			}
			// With local control the adapter keeps running; the poll retries the login.
			this.log.warn(
				'Cloud login failed – continuing with local gateway only, cloud login is retried on each poll.',
			);
		}

		await ensureContainer(this, 'groups', 'folder', 'Groups');

		// Poll interval: min 10 seconds; clamp to Node max delay
		const MAX_TIMER_MS = 2147483647;
		const intervalSecRaw = Number(this.config.pollIntervalSec);
		const intervalSec = Number.isFinite(intervalSecRaw) ? intervalSecRaw : 60;
		const intervalMs = Math.min(MAX_TIMER_MS, Math.max(10_000, Math.trunc(intervalSec * 1000)));

		this.baseIntervalMs = intervalMs;
		this.currentIntervalMs = intervalMs;

		await this.pollOnce();

		// Subscribe all writable states under apply folders (buttons + values)
		this.subscribeStates('groups.*.thermostats.*.apply.*.*');

		this._scheduleNextPoll();
		this._startPush();
	}

	// ============================================================================
	// LIVE UPDATES
	// ============================================================================

	_startPush() {
		// In local-only mode the cloud hears nothing of the thermostats.
		if (this.unloading || this.config.cloudPush === false || this.local?.mode === 'local') {
			return;
		}
		this.push = new CloudPush({
			client: this.client,
			log: this.log,
			setTimeout: (fn, ms) => this.setTimeout(fn, ms),
			clearTimeout: handle => handle && this.clearTimeout(handle),
			onMessage: message => {
				if (!this.unloading && applyPushMessage(this, message)) {
					this._pollSoon();
				}
			},
			onReconnected: () => this._pollSoon(),
		});
		this.push.start();
	}

	/** Fetch a pushed change: several in a row share one poll, never more often than every 10 s. */
	_pollSoon() {
		if (this.unloading || this.pushPollTimer) {
			return;
		}
		const delayMs = Math.max(PUSH_POLL_DELAY_MS, this.lastPollStart + PUSH_POLL_GAP_MS - Date.now());
		this.pushPollTimer = this.setTimeout(async () => {
			this.pushPollTimer = null;
			if (this.pollInFlight) {
				this._pollSoon(); // the running poll may have missed the change
				return;
			}
			await this.pollOnce();
			// The regular poll starts anew: its delay may still be that of a backoff.
			if (this.pollTimer) {
				this.clearTimeout(this.pollTimer);
				this.pollTimer = null;
			}
			this._scheduleNextPoll();
		}, delayMs);
	}

	// ============================================================================
	// FALLBACK POLLING
	// ============================================================================

	_scheduleNextPoll() {
		if (this.unloading) {
			return;
		}

		let delayMs;

		if (this.inFixedSchedule) {
			delayMs = this._msUntilNextFixedSlot();
			const nextTime = new Date(Date.now() + delayMs);
			this.log.info(
				`Fallback polling: next poll at fixed slot ${nextTime.toISOString()} (in ${Math.round(delayMs / 60000)} min)`,
			);
		} else if (this.currentIntervalMs > this.baseIntervalMs) {
			delayMs = this.currentIntervalMs;
			this.log.info(`Fallback polling: interval increased to ${Math.round(this.currentIntervalMs / 1000)}s`);
		} else {
			// Less cloud traffic while every thermostat is connected locally.
			delayMs = this.local
				? this.local.cloudPollIntervalMs(Object.values(this.thermostatSerial), this.currentIntervalMs)
				: this.currentIntervalMs;
		}

		this.pollTimer = this.setTimeout(() => {
			this.pollOnce()
				.catch(err => this.log.warn(`Poll error: ${err?.message || err}`))
				.finally(() => this._scheduleNextPoll());
		}, delayMs);
	}

	_replanPoll() {
		// During the error backoff the local connection does not change the
		// delay; restarting the timer would only postpone the next poll.
		if (
			this.unloading ||
			this.pollInFlight ||
			!this.pollTimer ||
			this.inFixedSchedule ||
			this.currentIntervalMs > this.baseIntervalMs
		) {
			return;
		}
		this.clearTimeout(this.pollTimer);
		this.pollTimer = null;
		this._scheduleNextPoll();
	}

	/**
	 * Calculate milliseconds until the next fixed slot (12:00 or 00:00).
	 */
	_msUntilNextFixedSlot() {
		const now = Date.now();
		const d = new Date(now);

		const today12 = new Date(d);
		today12.setHours(12, 0, 0, 0);

		const tomorrow0 = new Date(d);
		tomorrow0.setDate(tomorrow0.getDate() + 1);
		tomorrow0.setHours(0, 0, 0, 0);

		const tomorrow12 = new Date(d);
		tomorrow12.setDate(tomorrow12.getDate() + 1);
		tomorrow12.setHours(12, 0, 0, 0);

		// Pick the first candidate that is in the future
		for (const candidate of [today12, tomorrow0, tomorrow12]) {
			const ms = candidate.getTime() - now;
			if (ms > 0) {
				return ms;
			}
		}

		// Fallback: 12 hours
		return 12 * 60 * 60 * 1000;
	}

	_increasePollBackoff() {
		if (this.inFixedSchedule) {
			return; // already at maximum fallback level
		}

		if (this.currentIntervalMs >= BACKOFF_MAX_MS) {
			// Reached 1h ceiling – switch to fixed 12:00/00:00 schedule
			this.inFixedSchedule = true;
			this.log.warn(
				'Fallback polling: max backoff reached (1h). Switching to fixed schedule (next poll at 12:00 or 00:00).',
			);
		} else {
			// Double the interval, cap at 1h
			this.currentIntervalMs = Math.min(this.currentIntervalMs * 2, BACKOFF_MAX_MS);
		}
	}

	_resetPollInterval() {
		if (this.currentIntervalMs !== this.baseIntervalMs || this.inFixedSchedule) {
			this.log.info(
				`Fallback polling: device(s) reachable, resetting interval to ${Math.round(this.baseIntervalMs / 1000)}s`,
			);
		}
		this.currentIntervalMs = this.baseIntervalMs;
		this.inFixedSchedule = false;
	}

	// ============================================================================
	// POLL
	// ============================================================================

	async pollOnce() {
		this.log.debug('pollOnce(): polling GroupContents from cloud');
		if (this.unloading || this.pollInFlight) {
			return;
		}

		const client = this.client;
		if (!client) {
			return;
		}

		this.pollInFlight = true;
		this.lastPollStart = Date.now();
		this._anyOnlineThisPoll = false;
		this._hadThermostatsThisPoll = false;

		this.pollPromise = (async () => {
			const data = await client.getGroupContents();
			const groups = Array.isArray(data?.GroupContents) ? data.GroupContents : [];

			// success: mark connected + reset fail counters
			const wasDisconnected = this.warnedNoCloud;
			this.safeSetState('info.connection', true, true);
			this.pollFailCount = 0;
			this.warnedNoCloud = false;
			this._health.loginRejected = false;
			if (wasDisconnected && this.config.notifyOnCloudRecovered !== false) {
				raiseSystemNotification(this, 'cloudConnection', '✅ Cloud connection recovered.');
				sendNotification(this, '✅ Cloud connection recovered.').catch(() => {});
			}

			for (const group of groups) {
				if (this.unloading) {
					break;
				}

				await ensureGroupObjects(this, group);

				const thermostats = Array.isArray(group?.Thermostats) ? group.Thermostats : [];
				for (const t of thermostats) {
					if (this.unloading) {
						break;
					}
					await this.upsertThermostat(group, t);
				}
			}

			// Evaluate fallback polling after successful poll
			if (this._anyOnlineThisPoll) {
				this._resetPollInterval();
			} else if (this._hadThermostatsThisPoll) {
				this._increasePollBackoff();
			}
		})()
			.catch(err => {
				if (this.unloading) {
					return;
				}

				this._noteLoginError(err);
				const comm = this._isCommError(err);

				if (comm) {
					this.pollFailCount += 1;
					this._increasePollBackoff();

					if (this.pollFailCount >= this.POLL_FAIL_THRESHOLD) {
						this.safeSetState('info.connection', false, true);

						if (!this.warnedNoCloud) {
							this.log.warn(
								`Cloud communication failed ${this.pollFailCount}x. Adapter set info.connection=false. Last error: ${err?.message || err}`,
							);
							this.warnedNoCloud = true;
							if (this.config.notifyOnCloudOffline !== false) {
								const text = `⚠️ Cloud connection lost (${this.pollFailCount} failures). Last error: ${err?.message || err}`;
								raiseSystemNotification(this, 'cloudConnection', text);
								sendNotification(this, text).catch(() => {});
							}
						} else {
							this.log.debug(
								`Cloud communication still failing (${this.pollFailCount}x): ${err?.message || err}`,
							);
						}
					} else {
						this.log.warn(
							`Cloud poll failed (${this.pollFailCount}/${this.POLL_FAIL_THRESHOLD}): ${err?.message || err}`,
						);
					}
				} else {
					this.log.warn(`Poll error (non-comm): ${err?.message || err}`);
				}
			})
			.finally(() => {
				this.pollInFlight = false;
			});

		return this.pollPromise;
	}

	// ============================================================================
	// UPSERT: THERMOSTAT
	// ============================================================================

	async upsertThermostat(group, t) {
		const groupId = String(group?.GroupId ?? '');
		const thermostatId = String(t?.Id ?? '');
		if (!groupId || !thermostatId) {
			return;
		}

		const devId = `groups.${safeId(groupId)}.thermostats.${safeId(thermostatId)}`;

		// Cache mappings
		const serial = t?.SerialNumber ? String(t.SerialNumber) : '';
		if (serial) {
			this.thermostatSerial[thermostatId] = serial;
		}
		this.thermostatGroup[thermostatId] = groupId;
		this.local?.registerThermostat(serial, devId);

		const thermostatName = String(t?.ThermostatName || `Thermostat ${thermostatId}`);
		this.thermostatNameCache[thermostatId] = thermostatName;

		// TimeZone seconds (finite!)
		const tzSec = this._getTzSecFromThermostat(thermostatId, t);
		this.thermostatTimeZoneSec[thermostatId] = tzSec;

		// Ensure objects
		await ensureThermostatObjects(this, devId, { groupId, thermostatId, serialNumber: serial }, thermostatName);
		await ensureApplyObjects(this, devId);
		if (!this.movedStatesChecked.has(devId)) {
			this.movedStatesChecked.add(devId);
			await removeMovedStates(this, devId);
		}

		// Track online status for fallback polling
		// A thermostat connected to the local gateway counts as online, also when
		// the cloud does not see it (local-only mode or internet down).
		const localConnected = Boolean(serial && this.local?.isConnected(serial));
		const onlineNow = Boolean(t?.Online) || localConnected;
		this._hadThermostatsThisPoll = true;
		if (onlineNow) {
			this._anyOnlineThisPoll = true;
		}

		// Offline / online messages (once per outage)
		const notice = this.offlineNotice.update(thermostatId, {
			online: onlineNow,
			wasOnline: this.lastOnline[thermostatId],
			localReturnTold: localConnected && this.config.notifyOnLocalConnectionRestored !== false,
			localLoss: (serial && this.local?.localLoss(serial)) || null,
		});
		const gName = this.groupNameCache[groupId] || `Group ${groupId}`;
		if (notice.warn) {
			this.log.warn(`Thermostat OFFLINE: ${gName} / ${thermostatName} (ThermostatId=${thermostatId})`);
		}
		if (notice.notifyOffline && this.config.notifyOnThermostatOffline !== false) {
			const text = `⚠️ Thermostat offline: ${gName} / ${thermostatName}`;
			raiseSystemNotification(this, 'deviceConnection', text);
			sendNotification(this, text).catch(() => {});
		}
		if (notice.notifyOnline && this.config.notifyOnThermostatOnline !== false) {
			const text = `✅ Thermostat online: ${gName} / ${thermostatName}`;
			raiseSystemNotification(this, 'deviceConnection', text);
			sendNotification(this, text).catch(() => {});
		}
		this.lastOnline[thermostatId] = onlineNow;

		// Incoming EndTimes shown as thermostat-local no-Z
		const comfortEndLocal = toThermostatLocalNoZFromAny(t?.ComfortEndTime || '', tzSec);
		const boostEndLocal = toThermostatLocalNoZFromAny(t?.BoostEndTime || '', tzSec);

		// Write read-only states
		// Values the local gateway delivers win over the (slower) cloud values.
		const skip = localConnected && this.local ? this.local.localStateIds(serial) : new Set();
		await writeThermostatStates(this, devId, t, { comfortEndLocal, boostEndLocal, skip });
		this.activeSetpoint.schedule(devId);

		// Non-destructive prefill of apply.*
		await prefillApplyNonDestructive(this, devId, t);

		// Schedule
		if (!skip.has('schedule')) {
			await writeScheduleStates(this, devId, t?.Schedule);
		}

		// Energy
		if (this.client && serial) {
			await writeEnergyStates(this, devId, serial, {
				history: Number(this.config.energyHistory) || 0,
				viewType: Number(this.config.energyViewType) || 2,
			});
		}
	}

	// ============================================================================
	// ON STATE CHANGE (apply-only writes)
	// ============================================================================

	async onStateChange(id, state) {
		this.log.debug(`onStateChange(): id=${id} val=${state?.val}`);

		// ignore acked changes
		if (!state || state.ack) {
			return;
		}

		// Writable value states (e.g. setpoint, durationMinutes): acknowledge receipt
		if (!id.endsWith('.apply')) {
			this.safeSetState(id, { val: state.val, ack: true });
			return;
		}

		const client = this.client;
		if (!client) {
			return;
		}

		// Local gateway (beta): supported modes go straight to the thermostat
		// when it is connected locally and local commands are enabled.
		if (this.local?.allowCommands && (await this._tryLocalApply(id))) {
			this.safeSetState(id, { val: false, ack: true });
			return;
		}

		// In local-only mode the thermostat never talks to the cloud: a cloud
		// write would be accepted there but never reach the device.
		const blocked = this.local?.cloudApplyBlockedReason();
		if (blocked) {
			const modeFolder = id.split('.').slice(-2, -1)[0];
			this.log.warn(`Apply "${modeFolder}" blocked: ${blocked}`);
			this.safeSetState(id, { val: false, ack: true });
			return;
		}

		try {
			const conn = await this.getStateAsync('info.connection');
			if (!conn || conn.val !== true) {
				if (!this.warnedNoCloud) {
					this.log.warn(`Write blocked: no cloud connection (info.connection=false) id=${id}`);
					this.warnedNoCloud = true;
				}
				this.safeSetState(id, { val: false, ack: true });
				return;
			}
		} catch {
			// If we cannot read info.connection, be safe and block
			this.log.warn(`Write blocked: unable to read info.connection id=${id}`);
			this.safeSetState(id, { val: false, ack: true });
			return;
		}

		const parts = id.split('.');
		const idxG = parts.indexOf('groups');
		const idxT = parts.indexOf('thermostats');
		const idxApply = parts.indexOf('apply');
		if (idxG === -1 || idxT === -1 || idxApply === -1) {
			return;
		}

		const groupId = parts[idxG + 1];
		const thermostatId = parts[idxT + 1];
		const modeFolder = parts[idxApply + 1];

		// block writes if thermostat offline
		const online = await this._isThermostatOnline(groupId, thermostatId);
		if (!online) {
			this.log.warn(`Write blocked: thermostat offline (ThermostatId=${thermostatId}) id=${id}`);
			this.safeSetState(id, { val: false, ack: true });
			return;
		}

		// SerialNumber for writes (cache -> object fallback)
		let serial = this.thermostatSerial[thermostatId];
		if (!serial) {
			serial = await this._getSerialFromObject(groupId, thermostatId);
			if (serial) {
				this.thermostatSerial[thermostatId] = serial;
			}
		}
		if (!serial) {
			this.log.warn(`Apply ignored: SerialNumber unknown for thermostat ${thermostatId}.`);
			this.safeSetState(id, { val: false, ack: true });
			return;
		}

		const devPrefix = `groups.${safeId(groupId)}.thermostats.${safeId(thermostatId)}`;
		const baseName = this.thermostatNameCache[thermostatId] || `Thermostat ${thermostatId}`;

		try {
			await this.applyRouter({
				modeFolder,
				id,
				devPrefix,
				serial,
				thermostatId, // IMPORTANT for TZ-based EndTime send
				baseName,
			});
		} catch (e) {
			const comm = this._isCommError(e);
			this.log.error(`Apply failed for ${id}: ${e?.message || e}`);

			if (comm) {
				// on communication error, set connection false
				this.safeSetState('info.connection', false, true);
				this.warnedNoCloud = false;
			}
		} finally {
			this.safeSetState(id, { val: false, ack: true });
		}
	}

	/**
	 * Try to apply a mode via the local gateway.
	 *
	 * @param {string} id state id of the apply button
	 * @returns {Promise<boolean>} true if handled (successfully or with error)
	 */
	async _tryLocalApply(id) {
		const parts = id.split('.');
		const idxG = parts.indexOf('groups');
		const idxT = parts.indexOf('thermostats');
		const idxApply = parts.indexOf('apply');
		if (idxG === -1 || idxT === -1 || idxApply === -1) {
			return false;
		}
		const groupId = parts[idxG + 1];
		const thermostatId = parts[idxT + 1];
		const modeFolder = parts[idxApply + 1];
		const localModes = [
			'schedule',
			'manual',
			'comfort',
			'boost',
			'eco',
			'frostProtection',
			'vacation',
			'scheduleProgram',
		];
		if (!localModes.includes(modeFolder)) {
			return false;
		}
		let serial = this.thermostatSerial[thermostatId];
		if (!serial) {
			serial = await this._getSerialFromObject(groupId, thermostatId);
		}
		if (!serial || !this.local?.canCommand(serial)) {
			return false;
		}
		const devPrefix = `groups.${safeId(groupId)}.thermostats.${safeId(thermostatId)}`;
		try {
			return await this.local.apply(modeFolder, serial, devPrefix);
		} catch (e) {
			this.log.warn(`Local apply failed for ${id}: ${e?.message || e} – falling back to cloud`);
			return false;
		}
	}

	// ============================================================================
	// ON UNLOAD
	// ============================================================================

	async onUnload(callback) {
		try {
			this.log.info('onUnload(): stopping adapter');
			this.unloading = true;

			if (this.pollTimer) {
				this.clearTimeout(this.pollTimer);
			}
			this.push?.stop();
			if (this.pushPollTimer) {
				this.clearTimeout(this.pushPollTimer);
			}
			this.activeSetpoint.stop();

			if (this.local) {
				await Promise.race([this.local.stop(), delay(5000, undefined, { ref: false })]);
			}

			// Wait for in-flight poll (best effort)
			const p = this.pollPromise;
			if (p) {
				await Promise.race([p, delay(5000, undefined, { ref: false })]);
			}

			callback();
		} catch {
			callback();
		}
	}
}

// ============================================================================
// START
// ============================================================================

if (require.main !== module) {
	module.exports = options => new SchlueterThermostat(options);
} else {
	(() => new SchlueterThermostat())();
}
