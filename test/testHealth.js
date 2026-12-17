'use strict';

const { expect } = require('chai');
const { COMMAND, STALE_DNS_MS, collectHealth } = require('../lib/health');

/**
 * Checks the limits admin applies to a finding (adapterhealth.md).
 *
 * @param {object[]} findings answer
 */
function expectValid(findings) {
	expect(findings.length).to.be.at.most(20);
	const keys = new Set();
	for (const f of /** @type {any[]} */ (findings)) {
		expect(f.check).to.match(/^[A-Za-z0-9_-]{1,64}$/);
		expect(['error', 'warning', 'info']).to.include(f.severity);
		expect(['running', 'config', 'devices', 'security', 'recovery', 'tidy']).to.include(f.lens);
		for (const lang of ['en', 'de']) {
			expect(f.title[lang], `${f.check} title ${lang}`).to.be.a('string').and.not.empty;
			expect(f.title[lang].length).to.be.at.most(120);
			expect(f.message[lang], `${f.check} message ${lang}`).to.be.a('string').and.not.empty;
			expect(f.message[lang].length).to.be.at.most(500);
		}
		const key = `${f.check}\n${f.subject || ''}`;
		expect(keys.has(key), `duplicate ${key}`).to.equal(false);
		keys.add(key);
	}
}

describe('health: collectHealth', () => {
	const NOW = 1_800_000_000_000;

	it('answers getHealth', () => {
		expect(COMMAND).to.equal('getHealth');
	});

	it('reports nothing when all is well', () => {
		expect(collectHealth(undefined)).to.deep.equal([]);
		expect(
			collectHealth({ credentialsMissing: false, loginRejected: false, staleDnsClients: new Map() }, NOW),
		).to.deep.equal([]);
	});

	it('reports every known condition once', () => {
		const findings = collectHealth(
			{
				credentialsMissing: true,
				loginRejected: true,
				localStartFailed: true,
				localNoUpstream: true,
				localNoThermostat: true,
				staleDnsClients: new Map([
					['192.168.1.20', NOW - 60_000],
					['192.168.1.21', NOW - 1000],
				]),
			},
			NOW,
		);
		expectValid(findings);
		expect(findings.map(f => f.check)).to.deep.equal([
			'credentialsMissing',
			'loginRejected',
			'localStartFailed',
			'localNoUpstream',
			'localNoThermostat',
			'localStaleDns',
			'localStaleDns',
		]);
		expect(findings.filter(f => f.check === 'localStaleDns').map(f => f.subject)).to.deep.equal([
			'192.168.1.20',
			'192.168.1.21',
		]);
	});

	it('forgets a thermostat that no longer tries to connect', () => {
		const findings = collectHealth({ staleDnsClients: new Map([['192.168.1.20', NOW - STALE_DNS_MS - 1]]) }, NOW);
		expect(findings).to.deep.equal([]);
	});

	it('rates a rejected login as an error of operation', () => {
		expect(collectHealth({ loginRejected: true }, NOW)[0]).to.include({
			check: 'loginRejected',
			severity: 'error',
			lens: 'running',
		});
	});
});
