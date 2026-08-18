# Datenschutz und Daten-Lifecycle

Social MAN verarbeitet öffentliche Social-Media-Inhalte, Profilbezeichner,
Account-Metadaten, Nutzungs- und Analysedaten sowie interne Benutzer- und
Revisionsdaten. Workspace-Betreiber bleiben für Rechtsgrundlage, Information der
Betroffenen und die mit Plattformanbietern vereinbarten Rollen verantwortlich. Dieses
Dokument beschreibt die technischen Kontrollen; es ist keine Rechtsberatung.

## Datenkategorien und Zwecke

| Kategorie | Beispiele | Zweck | Standardfrist |
| --- | --- | --- | --- |
| Rohdaten | Webhook- und Provider-Payloads | Verifikation, Deduplizierung, Fehleranalyse | 30 Tage |
| Community | Kommentartext, Autorname, Provider-ID | Inbox, Moderation, Antworten | 730 Tage |
| Analytics | unverwechselte Provider-Metriken und Rohbelege | Reporting und Verlauf | 730 Tage |
| KI-Daten | validierte Ausgabe, Tool-Vorschläge, Provider-Request-ID | Assistenz und Nachvollziehbarkeit | 90 Tage |
| Benachrichtigungen | Token-, Upload- und Moderationshinweise | Betrieb | 180 Tage |
| Audit | Akteur, Aktion, Ressource, Grund, reduzierte Metadaten | Sicherheit und Revision | 2.555 Tage |
| Outbox | interne abgeschlossene Zustellereignisse | zuverlässige Verarbeitung | 30 Tage |
| Exportarchive | portabler Workspace-Export | Auskunft und Portabilität | 7 Tage |

OWNER und ADMIN können die Fristen innerhalb serverseitig und per Datenbank-Constraint
begrenzter Bereiche ändern. Auditdaten haben eine Mindestfrist von 365 Tagen. Kürzere
gesetzliche oder providerspezifische Pflichten haben Vorrang; Legal Hold ist noch kein
Produktfeature und muss vor einem entsprechenden Einsatz ergänzt werden.

Der Worker leert ältere verschlüsselte/Roh-Payloads, anonymisiert abgelaufene Kommentare
mit stabilen internen Tombstones, reduziert KI- und Moderationspayloads und entfernt
abgelaufene Analytics-, Notification-, Audit- und terminale Outbox-Datensätze. OAuth-
Geheimnisse folgen keinem normalen Retention-Fenster: Sie werden bei Disconnect oder
Workspace-Löschung nach einem offiziellen Widerrufsversuch lokal vernichtet.

## Portabler Export

Ein ADMIN oder OWNER kann einen Export anfordern. Pro Workspace darf nur ein Export
gleichzeitig laufen. Ein versionierter, retry-fester Worker-Lease erzeugt ein
`tar.gz`-Archiv mit:

- `data.ndjson`: Manifest, Workspace, Mitglieder, Retention-Policy und alle
  Workspace-Domänensätze in paginierter Form;
- `objects/`: referenzierte Originalmedien und erzeugte Varianten;
- Objekt-Manifestzeilen mit Storage-Key, Größe, MIME-Type und vorhandenem SHA-256.

OAuth-Token, eingewickelte Datenschlüssel, PKCE-State, AI-Credential-Ciphertext und
verschlüsselte Webhook-Rohkörper werden über eine feste Denyliste ausgeschlossen. Das
fertige Archiv erhält einen SHA-256-Wert, liegt privat im Object Storage und ist nur über
eine höchstens fünf Minuten gültige signierte Download-URL erreichbar. Das Archiv wird
nach der konfigurierten Frist gelöscht; Status und Prüfsumme bleiben ohne Download-Key
als Nachweis sichtbar.

Archive werden aktuell auf verschlüsseltem/ephemerem Worker-Scratch erzeugt. Produktion
muss dessen Kapazität auf die größte zulässige Workspace-Medienmenge auslegen, per
Filesystem-Quota begrenzen und den Worker ohne Netzwerkzugriff außer PostgreSQL und
Object Storage betreiben.

## Workspace-Löschung

Nur ein OWNER kann eine Löschung anfordern und muss den exakten Workspace-Slug
bestätigen. Danach gilt eine feste siebentägige Karenzzeit:

1. `deletionScheduledAt` friert sofort alle normalen Workspace-Mutationen an der
   zentralen Autorisierungsgrenze ein.
2. Lesen und explizites Stornieren bleiben möglich; offene Publishing-Targets werden
   atomar abgebrochen und ihre Jobaggregate korrigiert.
3. Nach Ablauf least der Worker die Anfrage. Er widerruft verfügbare Provider-Tokens
   über den offiziellen OAuth-Endpunkt, zerstört lokale Credential-Envelopes und löscht
   alle referenzierten Medien- und Exportobjekte idempotent.
4. Erst danach wird der Workspace in einer Transaktion kaskadiert gelöscht.
5. Außerhalb des Tenants bleibt ein minimaler, für die API nicht lesbarer Beleg mit
   gehashter Workspace-ID, Request-ID, Zeitpunkten, Löschzahlen, erwartetem
   Backup-Ablauf und eigener SHA-256-Prüfsumme zurück.

Leases verwenden `FOR UPDATE SKIP LOCKED`, Zustandsversionen, harte Versuchslimits und
exponentiellen Backoff. Ein Fehler hebt den Schreibstopp nicht auf; ein OWNER kann eine
noch nicht laufende oder fehlgeschlagene Löschung stornieren. Bereits laufende
Kaskaden sind nicht stornierbar.

## Backups, Wiederherstellung und Nachweise

Die Anwendung kann Datensätze aus unveränderlichen Backups nicht selektiv entfernen.
`backupMaximumDays` ist daher ein dokumentiertes Betriebsziel, keine Behauptung über
eine konkrete Infrastruktur. Produktions-Backups müssen verschlüsselt, zugriffsarm und
automatisch spätestens nach dieser Frist ablaufen. Restore-Runbooks müssen gelöschte
Workspace-IDs gegen Löschbelege prüfen und nach einer Wiederherstellung erneut entfernen,
bevor die Instanz freigegeben wird.

Der Löschbeleg beweist die Anwendungs- und Objektlöschung sowie das erwartete
Backup-Ablaufdatum, nicht die physische Vernichtung durch einen externen Backupanbieter.
Dieses Provider-Ereignis muss die Betriebsplattform separat protokollieren.

## Verifikation

- RLS schützt Policy, Exporte und Löschanfragen; die API sieht ohne Tenant-Kontext null
  Zeilen. Der globale Löschbeleg ist für `socialman_app` vollständig gesperrt.
- Separate Runtime-Rollen besitzen explizite Privilegien; der Worker darf
  cross-tenant leasen, die API nicht.
- Unit-Tests prüfen Archive, Objektlöschung, Retry/Dead-Letter und Revocation-Reihenfolge.
- Ein opt-in PostgreSQL-Test (`SOCIAL_MAN_TEST_DATABASE_URL=...`) führt Export- und
  Löschleases mit den real eingeschränkten Rollen aus und räumt seinen festen Testtenant
  anschließend auf.
- Vor Beta sind Restore-/Re-Deletion-Übung, KMS-Key-Rotation, große Exportfixtures und
  eine dokumentierte Datenschutz-Folgenabschätzung Release-Gates.
