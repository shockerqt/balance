# Balance web design preview

BAL-114 publishes the reviewed Balance web design at `/v2` and `/v2/` on
the existing dashboard origin. The dashboard entry point loads the preview
lazily for those exact paths. The terminal handles the root route and existing
entry points, including the OIDC callback.

## Local preview

From `apps/dashboard`, run `npm run dev` and open `/v2`. The
`VITE_DASHBOARD_UI=design` flag also renders the preview on the root of a
standalone design build.

## Features

- Diario shows daily and hourly totals, with quantity editing and selection
  actions in a bottom toolbar.
- Registrar provides food search, time and portion controls, and a staged
  list before adding to the diary.
- Biblioteca provides a searchable catalogue and an editor for nutrition
  values and saved portions.
- Resumen shows calorie and weight trends. Configuración contains goals,
  appearance, and the weight-tracking toggle.

Prototipo is the default. Configuración also offers Balance, which can be
opened directly with `/v2?estilo=balance`.

## Example data and delivery

The preview uses the in-memory dataset in `src/features/design-preview/state/`.
Diary and catalogue changes reset on reload. Only the colour scheme preference
is stored locally, under `balance.design.appearance`. The preview runs
independently of account login, the API and meal-log synchronization.
BAL-112 owns the later connection to real data. The preview scope excludes
MacroFactor.

The existing Deliver Balance Clients workflow publishes the dashboard artifact.
The dashboard browser E2E covers both the terminal and the isolated preview.
See [Balance delivery](../../../docs/delivery.md) for release verification and
rollback.
