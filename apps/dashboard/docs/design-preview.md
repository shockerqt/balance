# Balance web dashboard

The reviewed design runs at `/v2` and `/v2/` on the dashboard origin. It
uses the same Balance sign-in as the terminal. The OIDC redirect URI remains
the origin root. After handling the callback, the dashboard restores the
destination recorded when sign-in started.

Diario displays daily and hourly totals, with quantity and time editing and a
bottom toolbar for selecting, copying, moving and deleting entries. Biblioteca
lists personal and official foods. Official foods are read-only. Resumen uses
synced calorie and weight data. Configuración includes goals, appearance and
weight tracking. Prototipo is the default appearance. Use the appearance menu
or open `/v2?estilo=balance` to switch to Balance.

The dashboard requires authoritative source metadata before editing an existing
personal food. When an older API omits it, the user can still view the food and
use it in the diary.

## Local design fixture

Run `VITE_DASHBOARD_UI=design npm run dev` in `apps/dashboard` to use the
standalone design fixture. It runs independently of login and sync and resets
its example data on reload. The colour scheme is the only locally stored fixture
preference, under `balance.design.appearance`. The ordinary build uses real
account data.

## Delivery

In the first BAL-112 release, the terminal continues to serve `/`. Verify the
authenticated design on HTTPS `/v2`, including acknowledged edits after
reloading and sync with a mobile-compatible client, before reviewing the
default-route cutover. Confirm both the dashboard release source and the Daily
receipt for each delivery. Keep the previously verified dashboard artifact
available for rollback.

See [Balance delivery](../../../docs/delivery.md) for verification and recovery.
