'use strict';

/**
 * Notifications of the ioBroker notification system (bell in the admin, forwarded by the
 * notification-manager adapter). Independent of the messaging providers of
 * `notificationManager.js`.
 *
 * The scope and its categories are declared in `io-package.json` → `notifications`.
 */

/** Scope of the notifications, equal to `notifications[0].scope` in io-package.json. */
const SCOPE = 'schlueter-thermostat';

/**
 * Categories of the scope.
 * - deviceConnection: a thermostat went offline / came back online, or its local connection was lost / restored
 * - cloudConnection: the OJ cloud cannot be reached, or the connection recovered
 * - localGateway: warnings of local control (no thermostat connects, a thermostat is redirected while local control is off)
 */
const CATEGORIES = ['deviceConnection', 'cloudConnection', 'localGateway'];

/**
 * The part of the adapter that is used here.
 *
 * @typedef {object} NotifyingAdapter
 * @property {{systemNotifyEnabled?: boolean}} config settings
 * @property {{debug: (msg: string) => void}} log logger
 * @property {(scope: any, category: any, message: string) => unknown} [registerNotification] missing on old js-controllers
 */

/**
 * Raise a notification in the ioBroker notification system, if enabled in the settings
 * (`systemNotifyEnabled`, default on). Never throws: errors are logged at debug level.
 *
 * @param {NotifyingAdapter} adapter - The ioBroker adapter instance (config, log, registerNotification).
 * @param {string} category - One of {@link CATEGORIES}.
 * @param {string} message - The message text.
 * @returns {boolean} True when the notification was handed to the js-controller.
 */
function raiseSystemNotification(adapter, category, message) {
	if (!adapter?.config || adapter.config.systemNotifyEnabled === false) {
		return false;
	}
	if (!CATEGORIES.includes(category) || !message || typeof adapter.registerNotification !== 'function') {
		return false;
	}
	const logError = e => adapter.log.debug(`Could not register notification "${category}": ${e?.message || e}`);
	try {
		Promise.resolve(adapter.registerNotification(SCOPE, category, String(message))).catch(logError);
	} catch (e) {
		logError(e);
		return false;
	}
	return true;
}

module.exports = { SCOPE, CATEGORIES, raiseSystemNotification };
