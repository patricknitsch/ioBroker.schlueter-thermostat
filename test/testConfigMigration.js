'use strict';

const assert = require('node:assert/strict');
const { migrateNative } = require('../lib/config-migration');

describe('config-migration: migrateNative', () => {
	it('moves values of the old keys to the new names and removes the old keys', () => {
		const { changed, native } = migrateNative({
			apiKey: 'custom-key',
			appKey: 'default-key',
			localUpstreamPin: 'AB:CD',
			localUpstreamFingerprint: '',
			customerId: 3,
		});
		assert.equal(changed, true);
		assert.deepEqual(native, { appKey: 'custom-key', localUpstreamFingerprint: 'AB:CD', customerId: 3 });
	});

	it('keeps the new value when the old one is empty', () => {
		const { changed, native } = migrateNative({ apiKey: '', appKey: 'key', localUpstreamPin: '  ' });
		assert.equal(changed, true);
		assert.deepEqual(native, { appKey: 'key' });
	});

	it('creates the new key when only the old one exists', () => {
		const { native } = migrateNative({ apiKey: 'key' });
		assert.deepEqual(native, { appKey: 'key' });
	});

	it('changes nothing once migrated', () => {
		const input = { appKey: 'key', localUpstreamFingerprint: '' };
		const { changed, native } = migrateNative(input);
		assert.equal(changed, false);
		assert.deepEqual(native, input);
		assert.notEqual(native, input);
	});

	it('handles a missing native', () => {
		assert.deepEqual(migrateNative(undefined), { changed: false, native: {} });
	});
});
