# Web dashboard design reference (BAL-111)

Verbatim artboards for the web dashboard redesign that brings `apps/dashboard`
to parity with the mobile app. They are the source of truth for layout, copy,
spacing and tokens of the design preview under
`apps/dashboard/src/features/design-preview/`.

| Artboard | Screen | Implementation |
| --- | --- | --- |
| `Main.dc.html` | Diario + panel Registrar | `components/diary-view/`, `components/log-panel/` |
| `Biblioteca.dc.html` | Biblioteca + ficha de alimento | `components/library-view/` |
| `Resumen.dc.html` | Resumen (rangos, calorías, peso) | `components/summary-view/` |
| `Ajustes.dc.html` | Configuración | `components/settings-view/` |

Each artboard renders in light (`.bl`) and dark (`.bd`) using the same palette
as `apps/mobile/src/theme/palettes.ts`; the dashboard mirrors it as
`--bal-*` variables scoped to `[data-balance-scheme]` in
`apps/dashboard/src/styles/tokens.css`. Typography: Bricolage Grotesque for
display numbers and titles, Inter for body text.

The files are design-tool exports (`<x-dc>` templates with a `renderVals()`
script that fills sample data). They reference a `support.js` runtime that is
not part of this repository, so open them in the design tool or read them as
markup; do not serve them from the dashboard.

How to run the preview: see `apps/dashboard/docs/design-preview.md`.
