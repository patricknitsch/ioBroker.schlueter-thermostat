'use strict';

const assert = require('node:assert/strict');
const { getAdapterHelp } = require('../lib/help');

describe('help: getAdapterHelp', () => {
	it('answers with a help text and the read-only commands', () => {
		const answer = getAdapterHelp('schlueter-thermostat.0', { pollIntervalSec: 60, localMode: 'off' });
		assert.deepEqual(answer.commands, [
			{ command: 'help', write: false },
			{ command: 'getHealth', write: false },
			{ command: 'getStateUsages', write: false },
			{ command: 'getThermostats', write: false },
			{ command: 'checkLocalDns', write: false },
		]);
		for (const { command } of answer.commands) {
			assert.ok(answer.help.includes(command), command);
		}
		assert.equal(typeof answer.help, 'string');
		assert.ok(answer.help.includes('schlueter-thermostat.0.groups.<groupId>.thermostats.<thermostatId>'));
		assert.ok(answer.help.includes('apply.manual.setpoint'));
		assert.ok(answer.help.includes('every 60 s'));
		assert.ok(answer.help.includes('Local control is off'));
	});

	it('describes the local mode and whether commands go locally', () => {
		const relay = getAdapterHelp('schlueter-thermostat.1', { localMode: 'relay', localAllowCommands: true }).help;
		assert.ok(relay.includes('mode "relay"'));
		assert.ok(relay.includes('over the local connection'));
		const local = getAdapterHelp('schlueter-thermostat.1', { localMode: 'local', localAllowCommands: false }).help;
		assert.ok(local.includes('"Send commands locally" is off'));
		assert.ok(local.includes('the cloud never reaches the thermostat'));
	});

	it('uses the effective poll interval (minimum 10 s, default 60 s)', () => {
		assert.ok(getAdapterHelp('schlueter-thermostat.0', { pollIntervalSec: 5 }).help.includes('every 10 s'));
		assert.ok(getAdapterHelp('schlueter-thermostat.0').help.includes('every 60 s'));
	});
});
