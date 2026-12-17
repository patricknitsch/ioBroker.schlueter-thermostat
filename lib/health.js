'use strict';

/**
 * Answer to the message `getHealth` of admin (page "System health", common.supportedMessages.health):
 * what only this adapter knows is wrong, as a list of findings.
 *
 * A finding is a condition, not an event: it is in the answer as long as it is true. The answer is built
 * from what the adapter already knows; it sends no request to the cloud or a thermostat. A lost cloud
 * connection (`info.connection` = false) and thermostats that are offline (`online`, role `indicator.reachable`)
 * are not reported here: admin sees them itself.
 *
 * See https://github.com/ioBroker/ioBroker.docs/blob/master/docs/en/dev/adapterhealth.md
 */

const COMMAND = 'getHealth';

/** A thermostat that tried to connect within this time still has the stale DNS record. */
const STALE_DNS_MS = 2 * 3600_000;

/**
 * The findings, in the shape of `ioBroker.HealthFinding` (types of js-controller newer than 8.0.2):
 * `check` (kind, never changed between versions), `severity`, `lens` (area of the score), `subject` (without: the
 * instance), `title` (heading of all findings of a kind) and `message`, both in English and German.
 *
 * The status is what main.js and the local gateway know: `credentialsMissing` (a setting of the cloud login is
 * empty, the adapter does not start), `loginRejected` (the OJ cloud rejected the last login), `localStartFailed`
 * (the local gateway could not start, e.g. its port is in use), `localNoUpstream` (relay mode without hostname or IP
 * of the vendor gateway), `localNoThermostat` (no thermostat connected to the local gateway for 10 minutes) and
 * `staleDnsClients` (IP -> time a thermostat last tried to connect here while local control is off).
 *
 * @param {{ credentialsMissing?: boolean, loginRejected?: boolean, localStartFailed?: boolean,
 *   localNoUpstream?: boolean, localNoThermostat?: boolean, staleDnsClients?: Map<string, number> } | undefined} status
 *   what the adapter knows
 * @param {number} [now] the time (ms)
 * @returns {{ check: string, severity: string, lens: string, subject?: string,
 *   title: Record<string, string>, message: Record<string, string> }[]} the findings; empty when all is well
 */
function collectHealth(status, now = Date.now()) {
	const findings = [];
	if (!status) {
		return findings;
	}
	if (status.credentialsMissing) {
		findings.push({
			check: 'credentialsMissing',
			severity: 'error',
			lens: 'config',
			title: { en: 'OJ cloud login incomplete', de: 'OJ-Cloud-Anmeldung unvollständig' },
			message: {
				en: 'Username, password, app key or customer ID is missing, so the adapter does not start. Complete the settings.',
				de: 'Benutzername, Passwort, App-Key oder Kunden-ID fehlt, deshalb startet der Adapter nicht. Bitte die Einstellungen vervollständigen.',
			},
		});
	}
	if (status.loginRejected) {
		findings.push({
			check: 'loginRejected',
			severity: 'error',
			lens: 'running',
			title: { en: 'OJ cloud login rejected', de: 'OJ-Cloud-Anmeldung abgelehnt' },
			message: {
				en: 'The OJ cloud rejects the login. Check username, password, app key and customer ID in the settings.',
				de: 'Die OJ-Cloud lehnt die Anmeldung ab. Bitte Benutzername, Passwort, App-Key und Kunden-ID in den Einstellungen prüfen.',
			},
		});
	}
	if (status.localStartFailed) {
		findings.push({
			check: 'localStartFailed',
			severity: 'error',
			lens: 'running',
			title: { en: 'Local gateway not running', de: 'Lokales Gateway läuft nicht' },
			message: {
				en: 'Local control is on, but the local gateway could not start (see the log, e.g. the port is in use). The thermostats are only reached through the cloud.',
				de: 'Die lokale Steuerung ist an, aber das lokale Gateway konnte nicht starten (siehe Log, z. B. Port belegt). Die Thermostate werden nur über die Cloud erreicht.',
			},
		});
	}
	if (status.localNoUpstream) {
		findings.push({
			check: 'localNoUpstream',
			severity: 'error',
			lens: 'config',
			title: { en: 'Relay without vendor gateway', de: 'Relay ohne Hersteller-Gateway' },
			message: {
				en: 'Local control is in mode "Relay", but no hostname or IP of the vendor device gateway is set, so nothing can be relayed. Enter it on the tab "Local".',
				de: 'Die lokale Steuerung ist im Modus „Relay“, aber Hostname oder IP des Hersteller-Gateways fehlen, deshalb kann nichts weitergeleitet werden. Bitte im Reiter „Lokal“ eintragen.',
			},
		});
	}
	if (status.localNoThermostat) {
		findings.push({
			check: 'localNoThermostat',
			severity: 'warning',
			lens: 'devices',
			title: { en: 'No thermostat at the local gateway', de: 'Kein Thermostat am lokalen Gateway' },
			message: {
				en: 'No thermostat has connected to the local gateway for 10 minutes. Check the DNS record and the port, then power-cycle the thermostat.',
				de: 'Seit 10 Minuten hat sich kein Thermostat mit dem lokalen Gateway verbunden. Bitte DNS-Eintrag und Port prüfen und das Thermostat neu starten.',
			},
		});
	}
	for (const [ip, at] of status.staleDnsClients || []) {
		if (now - at > STALE_DNS_MS) {
			continue;
		}
		findings.push({
			check: 'localStaleDns',
			severity: 'warning',
			lens: 'devices',
			subject: String(ip).slice(0, 200),
			title: {
				en: 'Thermostats sent here while local control is off',
				de: 'Thermostate hierher geleitet, obwohl die lokale Steuerung aus ist',
			},
			message: {
				en: `The thermostat ${ip} tries to connect to this host: a local DNS record still sends it here, so it cannot reach the cloud and shows offline. Remove the DNS record and power-cycle the thermostat, or switch local control to "Relay".`,
				de: `Das Thermostat ${ip} versucht, sich mit diesem Host zu verbinden: Ein lokaler DNS-Eintrag leitet es noch hierher, deshalb erreicht es die Cloud nicht und ist offline. Bitte den DNS-Eintrag entfernen und das Thermostat neu starten oder die lokale Steuerung auf „Relay“ stellen.`,
			},
		});
	}
	return findings;
}

module.exports = { COMMAND, STALE_DNS_MS, collectHealth };
