---
title: "Wie ein 10-Minuten-Timeout meinen Optimierer unzuverlässig machte"
description: "Die CI meldete: kein Unique hilft. Lokal waren es +43 % Schaden. Ursache war eine Sicherheitsuhr in einer Suche, die wiederholbar sein sollte."
date: 2026-12-01
tags: ["ci", "testing", "determinism", "debugging", "claude-code"]
locale: "de"
translationSlug: "2026-12-wall-clock-timeout-determinism"
category: "tech"
draft: false
---

Mein Build-Planer für Path of Exile 2 veröffentlicht pro Klasse einen „besten Build“, den ein CI-Workflow berechnet. Dieselbe Eingabe muss denselben Build ergeben, auf jedem Rechner, bei jedem Lauf. Heute meldete die CI, dass der Witch kein Unique-Item hilft, während mein eigener Rechner dreimal hintereinander zwei Items mit 43 % mehr Schaden gefunden hatte.

## Der Aufbau

Das Projekt `poe2-ai-build-planner` rechnet mit einer echten Engine und sucht pro Klasse den besten Build nach einem versionierten Regelwerk. Ein Workflow berechnet alle acht Klassen und veröffentlicht die Ergebnisse, damit die App pro Klasse einen vorab gerechneten Build anbieten kann.

Die neueste Stufe in dieser Kette probiert Unique-Items aus. Sie nimmt den Sieger-Build und sucht Uniques, die ihn verbessern. Lokal kam die Witch mit zwei Items und 43 % mehr Schaden heraus. Ich habe das dreimal laufen lassen, dreimal dasselbe Ergebnis bekommen, geprüft, dass ein frisches Profil die veröffentlichte Zahl zeigt, und gemergt.

Dann lief der Workflow in der CI. Derselbe Sieger, dieselbe Regelversion, und bei der Witch: „kein Unique hilft“.

## Die irreführenden Hinweise

Als Erstes habe ich die Veröffentlichung gestoppt. Ein falsches veröffentlichtes Ergebnis ist schlimmer als ein spätes.

Die naheliegende Erklärung lautet „die CI ist anders“: ein anderer Seed, eine andere Abhängigkeit, ein anderer Build der Engine. Zwei Beobachtungen sprachen dagegen:

- Beide CI-Läufe lieferten pro Klasse dasselbe Ergebnis. Die CI war in sich wiederholbar.
- Weitere lokale Läufe änderten das Bild: Einer von fünf meldete ebenfalls „kein Unique hilft“.

Es ging also nicht um „CI gegen lokal“. Die Stufe hatte eine Stelle, an der das Ergebnis von etwas anderem abhing als von der Eingabe. Mein Rechner traf diese Stelle selten, die CI immer.

## Die Uhr

Die Suche hat eine Sicherheitsuhr von zehn Minuten. Dafür gibt es einen guten Grund: Eine Suche, die nie endet, soll weder ein Handy noch einen Runner ewig blockieren. Läuft die Uhr ab, bricht die Suche ab.

Damit ist die Uhr eine Eingabe. Eine Suche, die nach zehn Minuten abgeschnitten wird, kann ein anderes Ergebnis liefern als eine, die fertig wird. Und wie weit sie in zehn Minuten kommt, hängt vom Rechner ab.

Die Zahlen, gemessen auf der echten Engine. Die lokalen Läufe waren auf zwei Kerne begrenzt:

| Messung | Wert |
|---|---|
| Sicherheitsuhr | 600 s |
| Erste Suche der Unique-Stufe, erste Messung | 580,6 s |
| Erste Suchrunde, spätere Läufe | 466 bis 495 s |
| Zweite Suchrunde | 101 s |
| Erste Runde der Witch auf dem CI-Runner | 1120 s |

Lokal blieb die Suche unter der Grenze, aber nicht mit viel Abstand. Auf dem langsameren CI-Runner lief sie weit darüber, wurde abgeschnitten und meldete, dass nichts hilft. Dazu passt auch der eine fehlgeschlagene lokale Lauf von fünf: Auf meinem Rechner liefen an dem Tag mehrere andere Jobs, und eine Runde, die normalerweise 470 Sekunden braucht, benötigt nicht viel zusätzliche Last, um 600 zu überschreiten. Dieser letzte Teil ist meine Deutung; die Last während dieses Laufs habe ich nicht gemessen.

## Gemessen ist nicht bewiesen

Nach der ersten Messung hatte ich eine plausible Geschichte: lokal 580,6 von 600 Sekunden, ein langsamerer Runner, fertig. Akzeptiert habe ich sie noch nicht, aus einem Grund: Diese Zahl war nicht nach Runden aufgeteilt, die Uhr zählt aber pro Suchrunde. Hätten die Runden je 290 Sekunden gedauert, wäre die Geschichte falsch gewesen.

Der nächste Schritt war deshalb nicht die Korrektur, sondern eine Logzeile: die Dauer jeder Suchrunde. Sie zeigte 466 Sekunden für die erste Runde und 101 für die zweite. Schon die erste Runde allein lag nah an der Grenze. Dazu kam ein Unit-Test, der prüft, dass die Rundenzeiten im Protokoll landen, denn mit dieser Zeile debugge ich die Stufe ab jetzt.

Den Schlussbeweis lieferte die CI selbst. Der nächste Vorab-Rechenlauf protokollierte seine Rundenzeiten, und die erste Runde der Witch dauerte auf dem Runner 1120 Sekunden. Das ist fast das Doppelte der alten Grenze. Zu raten gab es nichts mehr.

## Die Korrektur, und was keine ist

Die Korrektur hat geändert, wie die Uhr für diese Stufe gilt, und die Regelversion auf 13 angehoben. Die besten Builds werden pro Regelversion gerechnet. Der Vorab-Rechenlauf startete also unter der neuen Version neu, statt Ergebnisse aus beiden Uhr-Regeln zu mischen.

Erst danach habe ich die Suche schneller gemacht. Die Reihenfolge ist wichtig. Eine schnellere Suche hätte meinen Rechner weiter von der Grenze entfernt und die CI vielleicht knapp darunter gebracht. Der Fehler wäre mit dem nächsten langsameren Runner oder dem nächsten größeren Item-Bestand zurückgekommen. Geschwindigkeit verschiebt die Kante, sie entfernt sie nicht.

Die Beschleunigung selbst war eine eigene Arbeit. Ein Messlauf zeigte, dass 478 von 507 Sekunden an einer einzigen Stelle anfielen. Ein Zwischenspeicher dort brachte die Stufe in meinem eigenen Lauf von 824 auf 678 Sekunden, bei identischem Ergebnis. Zwei Dinge habe ich vor dem Merge geprüft:

- Das Ergebnis mit Zwischenspeicher ist dasselbe wie ohne, auf der echten Engine.
- Die Tests bemerken, wenn der Zwischenspeicher abgeschaltet ist. Ich habe ihn absichtlich deaktiviert, und zwei Tests schlugen fehl. Ein Cache-Test, der auch ohne Cache grün ist, testet nichts.

Außerdem laufen die Unique-Tests jetzt in einer eigenen CI-Gruppe. Das verkürzt jeden Pull Request um etwa fünf Minuten.

## Was ich daraus mitnehme

Drei Regeln, die ich jetzt auf jede Berechnung anwende, die wiederholbar sein muss:

1. **Ein Zeitlimit nach Wanduhr in einer deterministischen Berechnung ist eine Eingabe.** Wenn es das Ergebnis ändern kann, gehört es ins Ergebnis: Entweder schlägt der Lauf laut fehl, wenn die Uhr auslöst, oder die Ausgabe sagt, dass sie abgeschnitten wurde. Ein normal aussehendes „nichts gefunden“ ist die schlechteste Variante.
2. **Drei identische lokale Läufe beweisen wenig.** Sie beweisen, dass das Ergebnis auf diesem Rechner bei dieser Last stabil ist. Entscheidend waren der fünfte Lauf und der langsamere Rechner.
3. **Protokolliere die Einheit, in der das Limit zählt.** Meine erste Zahl war eine Gesamtsumme, das Limit zählte pro Runde. Ohne das Protokoll pro Runde hätte ich eine Geschichte gehabt, keine Ursache.

Wo entscheidet in deiner Pipeline ein Timeout über das Ergebnis, ohne es dir zu sagen?
