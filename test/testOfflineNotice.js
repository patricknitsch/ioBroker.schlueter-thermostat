'use strict';

const assert = require('node:assert/strict');
const { OfflineNotice } = require('../lib/offline-notice');

describe('offline notice', () => {
	/**
	 * Runs polls one after the other.
	 *
	 * @param {Array<[boolean, ('waiting'|'reported'|null)?, boolean?]>} polls online, localLoss, localReturnTold
	 * @returns {string[]} what each poll reported
	 */
	const run = polls => {
		const notice = new OfflineNotice();
		/** @type {boolean|undefined} */
		let wasOnline;
		return polls.map(([online, localLoss = null, localReturnTold = false]) => {
			const r = notice.update('2', { online, wasOnline, localReturnTold, localLoss });
			wasOnline = online;
			assert.equal(r.warn, r.notifyOffline);
			return r.notifyOffline ? 'offline' : r.notifyOnline ? 'online' : '-';
		});
	};

	it('reports a cloud thermostat once per outage, at once', () => {
		assert.deepEqual(run([[true], [false], [false], [true], [true], [false]]), [
			'-',
			'offline',
			'-',
			'online',
			'-',
			'offline',
		]);
	});

	it('does not report an outage from before the start, but the return', () => {
		assert.deepEqual(run([[false], [false], [true]]), ['-', '-', 'online']);
	});

	it('stays quiet for a short local interruption', () => {
		assert.deepEqual(
			run([
				[true, null, true],
				[false, 'waiting'],
				[false, 'waiting'],
				[true, null, true],
			]),
			['-', '-', '-', '-'],
		);
	});

	it('leaves a longer loss to the message about the local connection', () => {
		assert.deepEqual(
			run([
				[true, null, true],
				[false, 'waiting'],
				[false, 'reported'],
				[false, 'reported'],
				[true, null, true],
			]),
			['-', '-', '-', '-', '-'],
		);
	});

	it('reports it after the grace time when that message is switched off', () => {
		assert.deepEqual(
			run([
				[true, null, true],
				[false, 'waiting'],
				[false],
				[false],
				[true, null, true],
			]),
			['-', '-', 'offline', '-', 'online'],
		);
	});

	it('reports the return when no local message tells it', () => {
		assert.deepEqual(
			run([
				[true, null, true],
				[false, 'reported'],
				[true, 'reported', false],
			]),
			['-', '-', 'online'],
		);
	});
});
