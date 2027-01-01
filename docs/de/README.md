# ioBroker.schlueter-thermostat

Fußbodenheizung mit **Schlüter DITRA-HEAT / OJ Microline WD5** (OWD5 / MWD5) in ioBroker – über die Hersteller-Cloud
und optional **lokal im eigenen Netz**.

---

## 🌍 Überblick

- 🌡 Raum- und Bodentemperatur, Heizstatus
- 🎯 Sollwerte und Regelmodi (Zeitplan, Komfort, Manuell, Boost, Eco, Urlaub, Frostschutz)
- 📅 Wochenzeitplan, ⚡ Energieverbrauch
- 🖥️ Device Manager mit Live-Anzeige und kompakter Steuerung
- 🔔 Benachrichtigungen (Telegram, Pushover, WhatsApp, E-Mail, Signal, Matrix, Synology Chat)
- 🏠 **Lokale Steuerung:** Der Adapter übernimmt die Rolle des Hersteller-Gateways – schneller, und auf
  Wunsch ganz ohne Cloud

---

## 🧠 Architektur

```
                         ┌──────────────── Cloud (Standard) ────────────────┐
ioBroker ── Adapter ─────┤  OWD5-API (lesen) · OCD5-API (schreiben)         ├── Thermostat
            │            └──────────────────────────────────────────────────┘
            │
            └─ Lokales Gateway (Port 9513 / 9533) ◄──── Thermostat (per DNS-Eintrag umgeleitet)
                  │
                  └─ Relay: leitet an die Hersteller-Cloud weiter (App funktioniert weiter)
```

Cloud und lokale Verbindung füllen **dieselben** Datenpunkte. Ist ein Thermostat lokal verbunden, kommen seine
Werte von dort – sofort statt per Abfrage.

---

## 🚀 Schnellstart

1. Adapter installieren und Instanz öffnen
2. Zugangsdaten eintragen:

| Einstellung | Hinweis |
| --- | --- |
| Username / Password | Login der eigenen App |
| OWD5 Base URL / Customer ID | Je nach App, siehe Tabelle unten (Standard: Customer ID **3**, Schlüter) |
| API Key | Standardwert gilt für alle WD5-Apps |
| Poll interval | Standard: 60 s (mindestens 10 s) |
| Live-Aktualisierung aus der Cloud | Standard: an. Änderungen in der App erscheinen in Sekunden (WD5, neu – Rückmeldungen willkommen) |

| App / Region | OWD5 Base URL | Customer ID | Geräte-Gateway (lokale Steuerung) |
| --- | --- | --- | --- |
| Schlüter HEAT CONTROL, Europa (WD5) | `https://owd5-sl003-app.ojelectronics.com` | 3 | `owd5-sl003-thermostat.ojelectronics.com`, Port 9513 |
| OJ Microline App (WD5, OWD5) | Standard-URL | 1 | `owd5-oj001-thermostat.ojelectronics.com`, Port 9513 |
| SWATT App (WD5) | Standard-URL | 99 | `owd5-r1099-thermostat.ojelectronics.com`, Port 9513 |
| Microtemp (WD5) | `https://owd5-mh015-app.ojelectronics.com` | 111 | – |
| OJ Microline mythermostat.info / Schlüter Nordamerika (WG4) | – | – | `na-thermos.ojelectronics.com`, Port 9533 |

Standard-URL = die vorbelegte `https://owd5-mh015-app.ojelectronics.com`. Alle WD5-Apps nutzen denselben API Key
(Standardwert).

3. Speichern – die Thermostate erscheinen unter `groups.<Gruppe>.thermostats.<Thermostat>` und im Device Manager.

Lokale Steuerung einrichten: siehe [Lokale Steuerung](#-lokale-steuerung).

---

## 🖥️ Device Manager

Admin → **Device Manager** → Instanz `schlueter-thermostat.X`. Jedes Thermostat ist eine kleine Karte mit seinen
Indikatoren und je Funktion einem Symbol; die Details zeigen eine kompakte Info-Liste.

### Karte

| Symbol | Bedeutung |
| --- | --- |
| <img src="../images/cloud.svg" width="20"> Cloud · <img src="../images/relay.svg" width="20"> Relay · <img src="../images/home.svg" width="20"> Lokal | Wie das Thermostat gerade verbunden ist |
| <img src="../images/fire.svg" width="20"> Heizt · <img src="../images/fire-off.svg" width="20"> Aus | Heizung aktiv |
| <img src="../images/thermometer.svg" width="20"> | Raumtemperatur |
| <img src="../images/floor.svg" width="20"> | Bodentemperatur |
| <img src="../images/target.svg" width="20"> | Sollwert des aktiven Modus (Eco 20 °C, Boost 35 °C, Urlaub/Frostschutz 5 °C, Zeitplan: aktueller Schaltpunkt) |
| <img src="../images/mode.svg" width="20"> | Regelmodus, mit dem Symbol des aktiven Modus in Grün |
| <img src="../images/flight.svg" width="20"> | Urlaub geplant oder aktiv |
| <img src="../images/bolt.svg" width="20"> | Energie (Cloud; im Modus „Nur lokal“ geschätzt) |

Jeder Indikator lässt sich in der Toolbar ein- und ausblenden.

### Funktionen

Jede Funktion ist ein eigenes Symbol auf der Karte und öffnet einen kleinen Dialog mit farbigem Balken oder fragt nach.
Ist das Thermostat offline und nicht lokal verbunden, erscheint nur ein Hinweis. Das Symbol des aktiven Modus ist grün
(„aktiv“ im Tooltip); nach einem Moduswechsel lädt die Karte neu, sobald das Thermostat den neuen Modus meldet (höchstens 15 s).

| Symbol | Funktion |
| --- | --- |
| <img src="../images/manual.svg" width="20"> | **Manuell**: Sollwert (5–35 °C) halten → *Anwenden* |
| <img src="../images/comfort.svg" width="20"> | **Komfort**: Sollwert (12–35 °C) und Dauer → *Start* |
| <img src="../images/rocket.svg" width="20"> | **Boost**: volle Heizleistung (35 °C) für eine Dauer → *Start* |
| <img src="../images/schedule.svg" width="20"> | **Zeitplan-Modus**: nach Rückfrage dem Wochenplan folgen |
| <img src="../images/eco.svg" width="20"> | **Eco**: nach Rückfrage Eco-Modus (20 °C) |
| <img src="../images/frost.svg" width="20"> | **Frostschutz** (5 °C) nach Rückfrage; bleibt an, bis du einen anderen Modus wählst |
| <img src="../images/flight.svg" width="20"> | **Urlaub**: aktiv, Beginn und Ende (JJJJ-MM-TT) → *Anwenden*; die Temperatur ist die des Thermostats |
| <img src="../images/calendar.svg" width="20"> | **Wochenplan**: eigene Seite mit einem Tab je Tag und den sechs Schaltpunkten (Zeit, Temperatur, aktiv). „OK“ schickt die Änderungen sofort ans Thermostat und meldet, ob es sie erhalten hat; ob es sie gespeichert hat, steht danach im Log. Nur mit lokaler Steuerung (WD5) |
| <img src="../images/edit.svg" width="20"> | **Umbenennen** |
| <img src="../images/bulb.svg" width="20"> | **Display blinken lassen** für 10 s, um das Thermostat zu finden (über die Cloud, nicht im Modus „Nur lokal“) |

Die Werte landen wie bei jeder Oberfläche in `apply.<Modus>.*`, danach wird `apply.<Modus>.apply` gedrückt.

### Toolbar der Instanz

| Symbol | Bedeutung |
| --- | --- |
| <img src="../images/cloud-ok.svg" width="20"> / <img src="../images/cloud-error.svg" width="20"> | Adapter mit der Cloud verbunden / nicht verbunden |
| <img src="../images/home.svg" width="20"> **1** | Lokales Gateway: Anzahl lokal verbundener Thermostate |
| <img src="../images/home-warning.svg" width="20"> Kein Thermostat | Gateway läuft, aber kein Thermostat verbunden → DNS-Eintrag prüfen |
| <img src="../images/home-error.svg" width="20"> Aus | Gateway läuft nicht (z. B. Port belegt) |
| <img src="../images/relay.svg" width="20"> / <img src="../images/relay-warning.svg" width="20"> / <img src="../images/relay-error.svg" width="20"> | Nur Relay: Hersteller-Gateway verbunden / nicht erreichbar / Zertifikat nicht vertraut |

### Details

Kompakte Liste wie beim Shelly-Adapter, beim Öffnen gelesen; Punkte ohne Wert entfallen. Fett: Thermostat- und
Seriennummer (kopierbar), Name, Online, Verbindung, Software, Regelmodus, Sollwert, Raum- und Bodentemperatur, Heizt,
Urlaub, Energie. Klein darunter: Komfort / Boost bis (im jeweiligen Modus), die Sollwerte Manuell / Komfort /
Frostschutz, Urlaubsbeginn und -ende, geschätzte Energie heute und Heizlast (lokale Steuerung).

---

## 🧩 Web Component

Der Adapter bringt die Web Component **Thermostat** (`<iob-schlueter-thermostat-card>`, [ioBroker web-components](https://github.com/ioBroker/web-components)) mit.
Hosts wie vis-2, devices oder admin bieten sie in ihrer Palette an; sie sieht aus wie die Kacheln von devices.

| Teil | Inhalt |
|---|---|
| Kopf | Symbol, Name, Modus und Sollwert; Verbindung, Heizen, Urlaub als Symbole; getönt, solange geheizt wird, rot, wenn offline; Nummern von Thermostat und Gruppe und die Seriennummer im Tooltip des Namens |
| Werte | Raum groß mit Trendpfeil und Min/Max von heute; Sollwert, Boden, Energie, Modus |
| Funktionen | dieselben Symbole und Dialoge wie im Device Manager (siehe [Funktionen](#funktionen)), ohne „Display blinken lassen“; der aktive Modus ist hervorgehoben. Temperaturen wählst du aus einer Liste. Der **Wochenplan** zeigt einen Knopf je Tag und die sechs Schaltpunkte; „Senden“ schickt die Änderungen (lokale Steuerung, WD5; sonst nur Anzeige) |
| Details | dazu ein Regler für den Sollwert: − / +, dann **Manuell halten** |

| Größe | Aufteilung |
|---|---|
| 1×1 | Symbol, Status-Symbole, großer Wert, Name, Status; Verlauf als blasse Linie dahinter |
| 2×½ | alles in einer Zeile |
| 2×1 | dazu die Werte und Funktionen |
| 1×2, 2×2 | dazu ein Diagramm mit Achsen (ohne Verlauf bekommen die Werte den Platz) |
| Höhe nach Inhalt | in Hosts, die `autoHeight` unterstützen |

Ein Klick auf die Kachel öffnet die Details: Funktionen, alle Werte und der Verlauf jedes Zahlenwerts (1 h bis 7 Tage, blätterbar), darunter die Geräteinformationen.
Der Verlauf kommt vom Standard-History-Adapter von ioBroker (Systemeinstellungen). Zeichnet er den Datenpunkt nicht auf, bleibt die Linie weg.

| Einstellung | Bedeutung |
|---|---|
| Instanz | Adapter-Instanz (leer: `schlueter-thermostat.0`) |
| Thermostat | Thermostat der Instanz (leer: das erste) |
| Großer Wert | Wert der Kachel (Automatisch: Raumtemperatur) |
| Verlauf auf der Kachel | aus, 6, 12, 24 h, 3 oder 7 Tage (Standard 24 h) |
| Anderer Datenpunkt für den Verlauf | leer: der große Wert |

Befehle laufen über dieselben `apply.<modus>.*`-Datenpunkte wie alle anderen Oberflächen. Solange ein Thermostat in
der Cloud offline ist (und nicht lokal verbunden), ist die Steuerung gesperrt; im Editor eines Hosts schreibt die Karte nichts.

| Host | Hinweis |
|---|---|
| Aura | in den Widget-Einstellungen **Klick auf die Komponente** auf **Komponente** stellen; standardmäßig gehört der Klick dem Widget und die Steuerung reagiert nicht |
| devices | die Karte erscheint unter „Widget hinzufügen“, sobald das Instanzobjekt das neue `common.webComponents` enthält: nach einem Update die Adapterdateien neu hochladen (`iobroker upload schlueter-thermostat`) und die Seite neu laden |

---

## 🧩 Datenpunkte

Pro Thermostat: `groups.<Gruppe>.thermostats.<Thermostat>`

| Bereich | Datenpunkte |
| --- | --- |
| Status | `online`, `unreachable` (Umkehrung von `online`), `heating`, `connection` (cloud / relay / local), `regulationMode`, `thermostatName`, `softwareVersion` |
| Einstellungen (Cloud) | `settings.sensorType` (1 Raum und Boden, 3 Boden, 4 Raum), `.openWindow` (Fenster-Erkennung), `.adaptiveMode` (adaptiver Modus) – nur Anzeige |
| Temperaturen | `temperature.room`, `temperature.floor` |
| Sollwerte | `setpoint.active`, `setpoint.manual`, `setpoint.comfort`, `setpoint.frostProtection` |
| Endzeiten | `endTime.comfort`, `endTime.boost` (Ortszeit des Thermostats) |
| Urlaub | `vacation.enabled`, `.begin`, `.end`, `.temperature` |
| Zeitplan | `schedule.day1` (Montag) … `day7`, je `event0…5` |
| Energie | `energy.value0…` (Cloud); mit lokaler Steuerung zusätzlich `energy.estimatedToday` / `estimatedTotal` (Heizzeit × Heizlast) und `energy.loadWatts` |

**Steuern** nur über die Apply-Ordner: Werte unter `apply.<modus>.*` setzen, dann `apply.<modus>.apply` auf
`true`.

| Modus | Nr. | Apply | Sollwert |
| --- | --- | --- | --- |
| Zeitplan | 1 | `apply.schedule` | aktueller Schaltpunkt |
| Komfort | 2 | `apply.comfort` | einstellbar, mit Dauer |
| Manuell | 3 | `apply.manual` | einstellbar |
| Urlaub | 4 | `apply.vacation` | 5 °C (fest im Gerät) |
| Frostschutz | 6 | `apply.frostProtection` | 5 °C |
| Boost | 8 | `apply.boost` | 35 °C, mit Dauer |
| Eco | 9 | `apply.eco` | 20 °C |
| Name | – | `apply.name` | – |
| Display blinken lassen | – | `apply.flash` | 10 s, um ein Thermostat zu finden (nur Cloud) |
| Wochenplan 🏠 | – | `apply.scheduleProgram` | je Schaltpunkt: `dayN.eventM.time` (HH:MM), `.temperature`, `.active` |

🏠 **Wochenplan** – nur mit lokaler Steuerung (WD5, „Befehle lokal senden“ an). Die Datenpunkte sind mit dem Plan
vorbelegt, den das Thermostat meldet; Zeiten / Temperaturen / aktiv ändern, dann `apply.scheduleProgram.apply`
drücken. Gesendet wird die ganze Woche. Aktive Schaltpunkte eines Tages müssen aufsteigend sein. Von einem echten
OWD5 angenommen (Relay); ob die App die Änderung zeigt, ist noch nicht bestätigt.

Nach dem Senden verbindet sich das Thermostat neu, damit der Adapter prüfen kann, ob es den Plan gespeichert hat. Es ist
dabei einige Sekunden offline, höchstens etwa 90 s; das Ergebnis steht im Log. Ein unveränderter Plan wird nicht gesendet.

---

## 🤖 Agenten-Hilfe (MCP)

Der Adapter beantwortet die Nachricht `help` (`common.supportedMessages.help`) mit einer Beschreibung seiner
Datenpunkte und Apply-Ordner für KI-Agenten (MCP). Der Befehl liest nur.

```javascript
sendTo('schlueter-thermostat.0', 'help', {}, response => log(response.help));
```

| Antwort | Inhalt |
| --- | --- |
| `help` | Text: Thermostat finden, lesbare Datenpunkte, Apply-Ordner, aktueller Modus der lokalen Steuerung, was vor einem Apply zu prüfen ist |
| `commands` | `help`, `getHealth`, `getStateUsages`, `getThermostats`, `checkLocalDns`, alle mit `write: false` |

---

## 🩺 Systemzustand von Admin

Der Adapter beantwortet die Nachricht `getHealth` (`common.supportedMessages.health`). Admin zeigt die Befunde auf der
Seite „System health“ und meldet einen Fehler als ioBroker-Benachrichtigung. Nur was Admin nicht selbst sieht, ohne
Anfrage an Cloud oder Thermostat; ein Befund verschwindet, sobald der Zustand vorbei ist. Eine verlorene
Cloud-Verbindung und Thermostate offline meldet Admin selbst.

| Prüfung | Schwere | Wann |
| --- | --- | --- |
| `credentialsMissing` | Fehler | Benutzername, Passwort, App-Key oder Kunden-ID fehlt |
| `loginRejected` | Fehler | die OJ-Cloud lehnt die Anmeldung ab |
| `localStartFailed` | Fehler | lokale Steuerung an, aber das lokale Gateway startete nicht (z. B. Port belegt) |
| `localNoUpstream` | Fehler | Modus „Relay“ ohne Hostname oder IP des Hersteller-Gateways |
| `localNoThermostat` | Warnung | seit 10 Minuten hat sich kein Thermostat mit dem lokalen Gateway verbunden |
| `localStaleDns` | Warnung | lokale Steuerung aus, aber ein Thermostat (IP) versucht noch, sich hier zu verbinden (in den letzten 2 Stunden) |

```javascript
sendTo('schlueter-thermostat.0', 'getHealth', { lang: 'de' }, findings => log(JSON.stringify(findings)));
```

## 🔗 Wo Datenpunkte verwendet werden

Der Adapter beantwortet die Nachricht `getStateUsages` (`common.supportedMessages.stateUsages`) für den Objekte-Tab von
Admin („Verwendung“). Der einzige fremde Datenpunkt der Einstellungen ist der `message`-State der
Synology-Chat-Instanz der Benachrichtigungen (`<instanz>.<kanal>.message`, ohne Kanal `<instanz>.#.message`). Ist die
Instanz gestoppt, gibt der js-controller ≥ 8.0.1 dieselbe Antwort mit `lib/stateUsagesCollector.js`
(`common.stateUsagesCollector`).

---

## 🔁 Abfrage und Fallback

| Situation | Cloud-Abfrage |
| --- | --- |
| Normal | im eingestellten Intervall (Standard 60 s) |
| **Live-Meldung** der Cloud | Temperaturen und Heizen sofort, andere Änderungen mit einer zusätzlichen Abfrage (höchstens alle 10 s) |
| Alle Thermostate **lokal** verbunden | seltener, Standard alle 300 s – die Werte kommen lokal |
| Cloud nicht erreichbar oder **alle** Thermostate offline | Intervall verdoppelt sich bis 1 h, danach nur noch 12:00 und 00:00 |
| Ein Thermostat wieder erreichbar | sofort zurück zum normalen Intervall |

Ein lokal verbundenes Thermostat zählt als online – im Modus „Nur lokal“ gibt es also kein Fallback, nur weil die
Cloud das Gerät nicht sieht.

Für ein lokal verbundenes Thermostat werden Live-Meldungen ignoriert, im Modus „Nur lokal“ sind sie aus. Bricht ihre
Verbindung ab, verbindet sich der Adapter selbst neu; die Abfrage läuft währenddessen weiter.

---

## 🔔 Benachrichtigungen

Tab **Benachrichtigungen**: Kanäle aktivieren (Telegram, Pushover, WhatsApp, E-Mail, Signal, Matrix,
Synology Chat). Ohne ausgewählte Instanz wird automatisch eine laufende genutzt.

| Meldung | Wann |
| --- | --- |
| ⚠️ / ✅ Thermostat offline / online | Erreichbarkeit des Thermostats ändert sich. Bei lokaler Steuerung erst nach 2 min und nicht zusätzlich zu „Lokale Verbindung verloren“ |
| ⚠️ / ✅ Cloud-Verbindung verloren / wiederhergestellt | Adapter erreicht die Cloud nicht mehr / wieder |
| ⚠️ / ✅ Lokale Verbindung verloren / wiederhergestellt | **Relay und Nur lokal:** Thermostat 2 min ohne lokale Verbindung, oder 10 min nach dem Start keines verbunden |

**ioBroker-Benachrichtigungen** (Option *In den ioBroker-Benachrichtigungen anzeigen*, standardmäßig an): dieselben Meldungen erscheinen auch im ioBroker-Benachrichtigungssystem (Glocke im Admin) – auch ohne Kanal; der Adapter notification-manager kann sie weiterleiten. Die Ereignis-Schalter oben gelten für beides.

| ioBroker-Kategorie | Schweregrad | Meldungen |
| --- | --- | --- |
| Thermostat offline/online | notify | Thermostat offline / online, lokale Verbindung verloren / wiederhergestellt |
| Cloud-Verbindung | notify | Cloud-Verbindung verloren / wiederhergestellt |
| Warnung der lokalen Steuerung | alert | Kein Thermostat mit dem lokalen Gateway verbunden, Thermostat umgeleitet obwohl die lokale Steuerung aus ist |

---

## 🏠 Lokale Steuerung

> Für Nutzer, die sich mit DNS und Hostnamen auskennen.
> Bestätigt an einem **OWD5** (Firmware 1013W220) in allen Modi; Heizstatus auch an Firmware 1013W213 geprüft. Die WG4-Serie (Nordamerika) ist unterstützt,
> aber nicht an echter Hardware getestet. Rückmeldungen willkommen.

Das Thermostat hält eine eigene Verbindung zum **Geräte-Gateway** des Herstellers. Ein DNS-Eintrag leitet sie auf
den ioBroker-Host um – am Thermostat wird nichts verändert. DNS-Eintrag löschen = alles wie vorher.

### Modi

| Modus | App | Steuerung aus ioBroker | Ohne Internet |
| --- | --- | --- | --- |
| **Aus** | ✔ | über die Cloud | ✘ |
| **Relay** ⭐ | ✔ (synchron) | lokal, sofort | ✔ Adapter übernimmt automatisch, zurück zum Relay ≤ 1 min nach Rückkehr des Internets (≈ 5 min, wenn das Hersteller-Gateway nur nicht mehr geantwortet hat) |
| **Nur lokal** | ✘ (offline) | lokal, sofort | ✔ |

### Einrichtung

1. ioBroker-Host eine **feste IP** geben.
2. Geräte-Gateway der eigenen App in der Tabelle unter [Schnellstart](#-schnellstart) nachsehen. Unsicher? Das
   DNS-Log des Thermostats (Pi-hole, AdGuard, Router) zeigt den abgefragten Hostnamen.
3. Diesen Hostnamen im DNS (Pi-hole, AdGuard, Router) auf den ioBroker-Host umleiten:
   - **Empfohlen – CNAME** auf den Namen des ioBroker-Hosts (z. B. `iobroker.lan`). Der Host behält seinen Namen;
     ein normaler Eintrag (A-Record) lässt Pi-hole den ioBroker-Host unter dem Thermostat-Namen anzeigen.
     Pi-hole: *Local DNS → CNAME Records*; das Ziel muss Pi-hole selbst kennen (eigener DNS-Eintrag oder DHCP).
   - Alternativ: Eintrag mit dem Hostnamen → **IP des ioBroker-Hosts**.
4. Tab **Lokal**: Modus **Relay**, Hostname und Port des Geräte-Gateways eintragen (Listen-Port = derselbe Port),
   „Befehle lokal senden“ an, speichern.
5. Thermostat **stromlos neu starten**.
6. Toolbar prüfen: <img src="../images/home.svg" width="20"> **1** = verbunden.
   <img src="../images/home-warning.svg" width="20"> „Kein Thermostat“ = DNS-Eintrag greift nicht.

Der Button **„DNS prüfen“** zeigt, wohin der Name aus Sicht von ioBroker zeigt. Läuft ioBroker in Docker mit
eigenem DNS, kann dort „Cloud“ stehen, obwohl die Umleitung für das Thermostat funktioniert.

### Gut zu wissen

- **Lokal ausführbar:** Zeitplan, Manuell, Komfort, Boost, Eco, Frostschutz, Urlaub, Wochenplan (WD5). Name und Blinken gehen immer über
  die Cloud (im Modus „Nur lokal“ werden sie abgelehnt).
- **Ein lokaler Befehl** kann bis zu 40 s dauern, wenn das WLAN des Thermostats schläft. Schlägt er fehl, geht er automatisch über die Cloud. Ausnahme: Der Wochenplan geht nur lokal.
- **Energie im Modus „Nur lokal“** kommt nicht aus der Cloud, sondern wird aus Heizzeit × Heizlast geschätzt.
- **Port 9513** (WG4: **9533**) muss frei und vom Thermostat erreichbar sein (Docker: Port freigeben, VLAN: Firewall).
- **Mehrere Thermostate:** ein DNS-Eintrag für alle (noch nicht an mehreren echten Geräten getestet).
- **Zurück zur Cloud:** Modus „Aus“, DNS-Eintrag löschen, Thermostat neu starten. Bleibt der Eintrag aktiv,
  warnt der Adapter.
- **Sicherheit:** Jedes Gerät im Netz kann den Gateway-Port erreichen – nur im vertrauenswürdigen Netz nutzen.

---

## 🐞 Fehlersuche

| Problem | Lösung |
| --- | --- |
| Toolbar <img src="../images/home-warning.svg" width="20"> „Kein Thermostat“ | DNS-Eintrag aktiv? Thermostat stromlos neu gestartet? Hostname und Port des richtigen Geräte-Gateways? Port 9513 / 9533 erreichbar? |
| Thermostat offline im Modus „Aus“ | DNS-Eintrag noch aktiv – löschen und Thermostat neu starten |
| Karte zeigt <img src="../images/cloud.svg" width="20"> Cloud trotz Relay | Thermostat ist nicht mit dem Adapter verbunden (siehe oben) |
| Thermostat ist ab und zu offline | Grund steht im Log: `Thermostat … is offline: …`. „the vendor gateway closed the connection“ = Seite des Herstellers. „nothing received …“, „network error“ oder `TLS handshake timeout` = WLAN prüfen: Signal, Energiesparen, Kanalwechsel oder nächtlicher Neustart des Access Points |
| Keine Cloud-Verbindung hinter einem Proxy | Node.js nutzt `HTTPS_PROXY` nur zusammen mit `NODE_USE_ENV_PROXY=1` (Node.js 22.21+ / 24+), z. B. in der Umgebung des ioBroker-Dienstes |
| Details nötig | Loglevel **debug**: alle Cloud-Abfragen und – bei lokaler Steuerung – jede Nachricht (`Thermostat (…)` / `Vendor gateway (…)`) |
