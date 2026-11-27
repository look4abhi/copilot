# Medborgarskapsprov – övningsapp

En webbapp för att öva inför det svenska medborgarskapsprovet. Frågorna är skrivna utifrån
utbildningsmaterialet *Sverige i fokus* (Universitets- och högskolerådet, 2026, 1:a upplagan).

- 232 flervalsfrågor fördelade på materialets 13 kapitel, med förklaring och sidhänvisning.
- **Öva per kapitel** med direkt återkoppling.
- **Övningsprov** med 20, 30 eller 50 blandade frågor och resultat per kapitel.
- **Repetera fel** och **Nya frågor**.
- **Snabbfakta** för varje kapitel.
- Statistiken sparas lokalt i webbläsaren (`localStorage`).

Frågorna är inte provets riktiga frågor.

## Köra

Öppna `index.html` i en webbläsare, eller servera mappen:

```
python3 -m http.server -d sverige-i-fokus 8000
```

## Filer

- `index.html` – appen (HTML, CSS och JavaScript utan byggsteg).
- `questions.js` – kapitel, snabbfakta och frågebank. Rätt svar står först i varje fråga; appen blandar alternativen.
