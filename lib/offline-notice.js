'use strict';

const NOTHING = Object.freeze({ warn: false, notifyOffline: false, notifyOnline: false });

/**
 * Decides when a thermostat is reported as offline and online again.
 *
 * A thermostat with local control reconnects now and then, and a longer loss of
 * the local connection has its own message. So nothing is reported while the
 * local grace time runs, and one outage leads to one message.
 */
class OfflineNotice {
	constructor() {
		/**
		 * Open outages: `waiting` (not reported yet), `local` (the message about the
		 * local connection told it) or `reported`.
		 *
		 * @type {Map<string, 'waiting'|'local'|'reported'>}
		 */
		this.outages = new Map();
	}

	/**
	 * @param {string} id thermostat id
	 * @param {object} now what the current poll found
	 * @param {boolean} now.online reachable through the cloud or locally
	 * @param {boolean|undefined} now.wasOnline same at the previous poll
	 * @param {boolean} now.localReturnTold connected locally, and the user is notified when that connection is back
	 * @param {'waiting'|'reported'|null} now.localLoss loss of the local connection: grace time runs, or the user was notified
	 * @returns {{warn: boolean, notifyOffline: boolean, notifyOnline: boolean}} what to do
	 */
	update(id, { online, wasOnline, localReturnTold, localLoss }) {
		const outage = this.outages.get(id);
		if (online) {
			this.outages.delete(id);
			// Not told if only the cloud sees the thermostat again or that message is switched off.
			const told = outage === 'waiting' || (outage === 'local' && localReturnTold);
			return { ...NOTHING, notifyOnline: wasOnline === false && !told };
		}
		// An outage from before the start of the adapter is not reported.
		if (outage === 'reported' || outage === 'local' || (!outage && wasOnline !== true)) {
			return NOTHING;
		}
		if (localLoss === 'waiting') {
			this.outages.set(id, 'waiting');
			return NOTHING;
		}
		if (localLoss === 'reported') {
			this.outages.set(id, 'local');
			return NOTHING;
		}
		this.outages.set(id, 'reported');
		return { warn: true, notifyOffline: true, notifyOnline: false };
	}
}

module.exports = { OfflineNotice };
