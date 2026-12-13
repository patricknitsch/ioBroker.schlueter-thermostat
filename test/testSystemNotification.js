'use strict';

const assert = require('node:assert/strict');
const ioPackage = require('../io-package.json');
const { SCOPE, CATEGORIES, raiseSystemNotification } = require('../lib/systemNotification');

/**
 * @param {Record<string, unknown>} [config] instance config
 * @param {(scope: string, category: string, message: string) => unknown} [register] fake registerNotification
 */
function createAdapter(config = {}, register) {
	/** @type {{ scope: string, category: string, message: string }[]} */
	const calls = [];
	/** @type {string[]} */
	const logs = [];
	return {
		calls,
		logs,
		config,
		log: { debug: (/** @type {string} */ msg) => logs.push(msg) },
		/** @type {((scope: string, category: string, message: string) => unknown) | undefined} */
		registerNotification:
			register ||
			((scope, category, message) => {
				calls.push({ scope, category, message });
				return Promise.resolve();
			}),
	};
}

describe('systemNotification', () => {
	it('declares the scope and every category in io-package.json', () => {
		const scope = /** @type {any[]} */ (ioPackage.notifications).find(n => n.scope === SCOPE);
		assert.ok(scope, 'scope in io-package.json');
		assert.deepEqual(scope.categories.map((/** @type {any} */ c) => c.category).sort(), [...CATEGORIES].sort());
	});

	it('registers a notification by default', () => {
		const adapter = createAdapter({});
		assert.equal(raiseSystemNotification(adapter, 'deviceConnection', 'offline'), true);
		assert.deepEqual(adapter.calls, [{ scope: SCOPE, category: 'deviceConnection', message: 'offline' }]);
	});

	it('does nothing when disabled in the settings', () => {
		const adapter = createAdapter({ systemNotifyEnabled: false });
		assert.equal(raiseSystemNotification(adapter, 'deviceConnection', 'offline'), false);
		assert.equal(adapter.calls.length, 0);
	});

	it('ignores unknown categories and empty messages', () => {
		const adapter = createAdapter({});
		assert.equal(raiseSystemNotification(adapter, 'unknown', 'x'), false);
		assert.equal(raiseSystemNotification(adapter, 'cloudConnection', ''), false);
		assert.equal(adapter.calls.length, 0);
	});

	it('never throws when the js-controller rejects or throws', async () => {
		const rejecting = createAdapter({}, () => Promise.reject(new Error('no')));
		assert.equal(raiseSystemNotification(rejecting, 'localGateway', 'warn'), true);
		await new Promise(resolve => setImmediate(resolve));
		assert.ok(rejecting.logs[0].includes('no'));

		const throwing = createAdapter({}, () => {
			throw new Error('sync');
		});
		assert.equal(raiseSystemNotification(throwing, 'localGateway', 'warn'), false);
		assert.ok(throwing.logs[0].includes('sync'));
	});

	it('does nothing without registerNotification (old js-controller)', () => {
		const adapter = createAdapter({});
		adapter.registerNotification = undefined;
		assert.equal(raiseSystemNotification(adapter, 'deviceConnection', 'x'), false);
	});
});
