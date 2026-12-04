# Design preview (`VITE_DASHBOARD_UI=design`)

BAL-111 replaces the dashboard UI design-first: a static implementation of the
artboards in `docs/design/reference/web/` running on in-memory mock data.

## Gate

`src/main.tsx` renders `DesignApp` only when the build sets
`VITE_DASHBOARD_UI=design`. Every other build (CI, `Deliver Balance Clients`,
production) keeps the terminal app (`src/app.tsx`) unchanged. The preview is
loaded with a lazy import, so default bundles tree-shake it away.

```bash
VITE_DASHBOARD_UI=design npm run dev     # http://localhost:3000
VITE_DASHBOARD_UI=design npm run build
```

## Scope

- Side navigation: Diario, Biblioteca, Resumen, Configuración (stacks as a tab
  row under 820 px).
- Diario: date navigation, week strip, calorie and macro meters, meals grouped
  by hour, batch copy / move / delete.
- Registrar panel: search (`/` focuses it), Ahora / Otra hora, staging list
  with portion adjust, inline food creation, commit to the diary.
- Biblioteca: search, Frecuentes / A–Z / Recientes, table, food sheet editing
  values and saved portions, delete.
- Resumen: 7/14/30/90-day ranges, averages, calorie bars with the goal line,
  weight line chart and today's weight stepper.
- Configuración: goals, appearance (Sistema / Claro / Oscuro, persisted in
  `localStorage` key `balance.design.appearance`), weight tracking toggle.
  Import MacroFactor and Cerrar sesión are shown but not wired.

## Not wired yet (BAL-112)

Auth, `src/services/**`, meal-log sync and the remote repository are untouched.
All data comes from `state/mock-data.ts` and resets on reload; only the
appearance preference persists.

## Structure

```
src/features/design-preview/
  design-app.tsx            shell + view switch
  hooks/use-design-store.ts useReducer + appearance persistence
  state/mock-store.ts       pure reducer and selectors (tested)
  state/mock-data.ts        deterministic sample data
  state/dates.ts, format.ts es-CL date and number helpers
  components/<view>/        one folder per view, CSS Modules
```

Reducer tests: `tests/design-mock-store.test.ts` (`npm test`).
