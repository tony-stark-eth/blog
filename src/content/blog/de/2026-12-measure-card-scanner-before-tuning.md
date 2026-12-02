---
title: "Wie ich meinen Karten-Scanner vermessen habe, bevor ich ihn tune"
description: "Ein synthetischer Fotosatz machte aus Vermutungen über meinen Karten-Scanner Zahlen. Texterkennung der Kartennummer hob danach Top-1 in beiden Sätzen."
date: 2026-12-02
tags: ["computer-vision", "ocr", "embeddings", "testing", "claude-code"]
locale: "de"
translationSlug: "2026-12-measure-card-scanner-before-tuning"
category: "tech"
draft: false
---

Mein `tcg-scanner` nimmt ein Foto einer Sammelkarte und sucht die passende Karte in einem Katalog mit 59.913 Karten. Wie oft er dabei richtig liegt, wusste ich bis diese Woche nicht. Jede Änderung an der Trefferlogik war geraten, also habe ich vor dem Tuning erst einmal eine Messung gebaut.

## Der Aufbau

Das Matching läuft über Bild-Embeddings von Voyage. Jede Katalogkarte bekommt einen Vektor, das Foto bekommt einen Vektor, und die nächsten Vektoren sind die Kandidaten. Ohne Rückfrage gespeichert wird ein Scan nur bei einem klaren Ergebnis: Der Abstand zwischen Platz eins und Platz zwei muss größer sein als eine Marge. Sonst fragt die Scan-Seite nach, welche Karte es ist.

Diese Regel gab es schon vor der Messung, mit einer Marge von 0,03. Die Zahl war geschätzt.

### Der Vektorimport

Zuerst brauchte der Katalog Vektoren. Der vollständige Import lief stundenlang im Hintergrund und endete mit 55.688 von 59.913 Karten. Die fehlenden 4.225 habe ich einzeln nachgeholt, danach blieben 2.212 ohne Vektor. 25 davon habe ich stichprobenartig geprüft: Alle 25 lieferten an der Bildquelle einen 404. Kein erneuter Versuch repariert ein Bild, das es nicht gibt, also bleiben diese Karten vorerst ohne Vektor.

## Ein synthetischer Fotosatz

Hunderte echte Kartenfotos mit bekannter Lösung habe ich nicht. Was ich habe, sind die Kartenbilder selbst. Das Messwerkzeug erzeugt daraus Fotos: Es nimmt Katalogbilder und verzerrt sie, in zwei Schwierigkeitsstufen, „easy“ und „medium“. Weil jedes synthetische Foto von einer bekannten Karte stammt, ist die richtige Antwort immer bekannt.

Der erste Satz hatte 200 Fotos. Englische Karten fielen wegen eines Weiterleitungsproblems beim Abruf ihrer Bilder heraus, dieser Satz deckt sie also nicht ab. Diese Lücke behalte ich im Kopf, wenn ich die Zahlen lese.

Die erste Messung:

| Satz | Top-1 | Top-5 |
|---|---|---|
| medium | 78,0 % | 93,5 % |
| easy | 86,5 % | 95,5 % |

Zwei Dinge fielen auf. Die richtige Karte ist fast immer unter den ersten fünf, die Embeddings finden also die richtige Gegend. Und die Lücke zwischen Top-1 und Top-5 ist genau die Stelle, an der ein zweites Signal helfen kann.

### Die Marge kalibrieren

Mit Messdaten war die Marge keine Schätzung mehr. Die Kalibrierung senkte sie von 0,03 auf 0,025, und das README nennt jetzt die gemessenen Trefferquoten zusammen mit der Methode. Der letzte Teil ist mir wichtig: Eine Zahl im README ohne den Weg dorthin verleitet dazu, sie mit einer ganz anderen Messung zu vergleichen.

### Teure Aufrufe cachen

Jeder Messlauf kostet 200 Voyage-Aufrufe pro Satz. Als ein Werkzeug die Ausgabe eines Laufs abgeschnitten hat, habe ich nicht noch einmal bezahlt: Das Messwerkzeug cacht die Embeddings, also habe ich den Lauf aus dem Cache wiederholt. Eine Messung zu wiederholen sollte nichts kosten, sonst fängt man an, sie zu vermeiden.

## Texterkennung als Zweitmeinung

Auf jeder Karte steht ihre Nummer. Wenn ich die lesen kann, muss das Embedding nicht allein entscheiden. Ich habe Tesseract eingebaut, um die Kartennummer aus dem Foto zu lesen. Es greift nur ein, wenn das Embedding-Ergebnis unklar ist.

Auf dem Medium-Satz:

| Messung | Ohne OCR | Mit OCR |
|---|---|---|
| Top-1 | 78,5 % | 83,0 % |
| Ohne Rückfrage gespeichert | 61 von 200 | 88 von 200 |

Der Ausgangswert lag in diesem Vergleichslauf bei 78,5 %, einen halben Punkt über der ersten Messung. Die Texterkennung hat 27-mal eine Karte gewählt und lag alle 27 Male richtig. In 111 Fällen fand sie nichts Brauchbares und hielt sich raus. Genau das soll eine Zweitmeinung tun, wenn sie den Text nicht lesen kann.

Auf dem leichten Satz stieg Top-1 von 87,0 auf 89,5 %. Die Texterkennung wählte 32-mal eine Karte, jedes Mal die richtige, und 114 statt 82 Fotos wurden ohne Rückfrage gespeichert.

### Zwei Fehler, die die Zahlen aufgedeckt haben

Beim Durchsehen der Fehlschläge habe ich zwei echte Fehler im `CardNumberFinder` gefunden:

1. **Seltenheiten verhinderten jeden Treffer.** Kartennummern mit einer Seltenheitsangabe wie SR oder SSP passten nie.
2. **Eine abgeschnittene Nummer wählte die kürzere Karte.** In einem Lauf las die Texterkennung `…-073S`, und das ist auch der Anfang von `…-073SSP`. Der Finder nahm die kürzere Karte. Das war der einzige falsche OCR-Treffer, den ich gesehen habe, und er kam von einem zu großzügigen Präfix-Vergleich.

Beide Korrekturen laufen als eigene Nacharbeit und stecken nicht in den Zahlen oben. Ohne den Messsatz hätte ich die 111 Fälle ohne Ergebnis nur als vages Gefühl wahrgenommen, dass die Texterkennung wenig bringt.

## Die LLM-Zweitmeinung, die sich noch nicht messen ließ

Die zweite Idee war ein Vision-Modell als weitere Meinung bei unklaren Fällen, rotierend über freie Modelle bei OpenRouter. Vor dem Pull Request habe ich Gemini aus der Standardliste genommen. Ob ein Gemini-Schlüssel Geld kostet, hängt vom Google-Projekt dahinter ab, und eine Zweitmeinung, die still Kosten verursacht, will ich nicht als Standard.

Dann der Probelauf mit 30 Fotos: Kein Modell lieferte eine brauchbare Antwort. Dafür gab es zwei Gründe. Nemotron, eines der freien Modelle, nimmt keine Bild-URLs an. Und das tägliche Kontingent für freie Modelle war auf meinem Schlüssel schon aufgebraucht: 1.001 von 1.000 Anfragen. Die Messung für den LLM-Weg musste auf den nächsten Tag warten.

Das ist der ehrliche Stand. Der Code ist gemergt, seine Tests sind grün, und ob er die Trefferquote verbessert, weiß ich noch nicht. Er bleibt hinter derselben Regel „nur bei unklaren Fällen“ wie die Texterkennung, bis die Zahlen etwas anderes sagen.

## Was sich an meiner Arbeit am Scanner geändert hat

Drei Regeln, nach denen ich bei diesem Scanner jetzt vorgehe:

1. **Kein Tuning ohne Messsatz.** Die Marge von 0,03 wirkte vernünftig, bis es Daten gab, an denen man sie prüfen konnte. Fotos aus dem Katalog zu erzeugen hat gereicht, um diese Daten zu bekommen.
2. **Falsche Treffer getrennt von Fehlschlägen zählen.** 111-mal „nichts gefunden“ ist harmlos. Ein einziger falscher Treffer, der ohne Rückfrage gespeichert wird, ist es nicht. Der Fall `…-073S` fiel nur auf, weil ich mir beide Zahlen angesehen habe.
3. **Wissen, was der Satz nicht abdeckt.** Synthetische Verzerrung ist keine Handykamera bei schlechtem Licht, und englische Karten fehlen. Die Zahlen sagen mir, welche Änderung besser ist, nicht wie gut der Scanner bei echten Fotos ist. Dafür braucht es meine eigenen Fotos, und das ist der nächste Schritt.

Wie misst du einen Matcher, solange du noch keine gelabelten echten Daten hast?
