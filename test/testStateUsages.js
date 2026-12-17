'use strict';

const { expect } = require('chai');
const { COMMAND, collectStateUsages, toRequest } = require('../lib/stateUsages');

const CONFIG = {
	notifyEnabled: true,
	notifyUseSynoChat: true,
	notifyInstanceSynoChat: 'synochat.0',
	notifyChannelSynoChat: 'alerts',
};

describe('stateUsages', () => {
	it('answers getStateUsages', () => {
		expect(COMMAND).to.equal('getStateUsages');
	});

	it('reports the Synology Chat state of the notifications', () => {
		expect(collectStateUsages('schlueter-thermostat.0', CONFIG, { lang: 'de' })).to.deep.equal({
			version: 1,
			usages: [
				{
					id: 'synochat.0.alerts.message',
					access: ['write'],
					where: ['Benachrichtigungen', 'Synology Chat'],
					link: '#tab-instances/config/system.adapter.schlueter-thermostat.0/tabNotifications',
				},
			],
		});
	});

	it('marks the usage inactive while notifications are off', () => {
		const answer = collectStateUsages('schlueter-thermostat.0', { ...CONFIG, notifyEnabled: false }, {});
		expect(answer.usages[0]).to.include({ active: false });
		expect(answer.usages[0].where[0]).to.equal('Notifications');
	});

	it('uses all channels (#) without a channel', () => {
		const answer = collectStateUsages('schlueter-thermostat.0', { ...CONFIG, notifyChannelSynoChat: ' ' }, {});
		expect(answer.usages.map(u => u.id)).to.deep.equal(['synochat.0.#.message']);
	});

	it('reports nothing without Synology Chat or instance', () => {
		for (const cfg of [
			{ ...CONFIG, notifyUseSynoChat: false },
			{ ...CONFIG, notifyInstanceSynoChat: '' },
			{},
			undefined,
		]) {
			expect(collectStateUsages('schlueter-thermostat.0', cfg, {})).to.deep.equal({ version: 1, usages: [] });
		}
	});

	it('filters by ids', () => {
		expect(collectStateUsages('schlueter-thermostat.0', CONFIG, { ids: ['other.0.x'] }).usages).to.deep.equal([]);
		expect(
			collectStateUsages('schlueter-thermostat.0', CONFIG, { ids: ['synochat.0.alerts.message'] }).usages,
		).to.have.length(1);
	});

	it('reads an invalid request as a request for everything', () => {
		expect(toRequest(null)).to.deep.equal({ lang: 'en' });
		expect(toRequest({ ids: ['a', 1, ''], lang: 'de' })).to.deep.equal({ ids: ['a'], lang: 'de' });
	});
});
