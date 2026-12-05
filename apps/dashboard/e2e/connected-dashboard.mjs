import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { connectSyncPeer } from './sync-peer.mjs';

const primaryIdentity = { username: 'e2e', password: 'e2e-password' };
const secondaryIdentity = { username: 'second', password: 'e2e-second-password' };
const peerConfig = {
  issuer: process.env.OIDC_ISSUER ?? 'http://127.0.0.1:8180/realms/balance-e2e',
  socketUrl: process.env.E2E_SYNC_URL ?? 'ws://127.0.0.1:8080/ws/sync',
};
const historicalBrothId = '20000000-0000-4000-8000-000000000033';
const webFoodName = 'E2E web-created ingredient';
const peerFoodName = 'E2E peer-created soup';
const santiagoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' });

export async function allowFixtureNetwork(context, baseUrl) {
  const wsOrigin = new URL(peerConfig.socketUrl).origin;
  const apiOrigin = process.env.E2E_API_URL ?? wsOrigin.replace(/^ws/, 'http');
  const httpOrigins = new Set([new URL(baseUrl).origin, new URL(peerConfig.issuer).origin, new URL(apiOrigin).origin]);
  await context.route('**/*', (route) =>
    httpOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
  );
  await context.routeWebSocket((url) => url.origin !== wsOrigin, (socket) => socket.close());
}

async function login(target, baseUrl, { username, password }) {
  await target.getByRole('button', { name: 'login' }).click();
  const usernameInput = target.locator('#username');
  await usernameInput.fill(username);
  await target.locator('#password').fill(password);
  const authorizeUrl = new URL(target.url());
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), `${baseUrl}/`);
  assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256');
  await target.locator('#kc-login').click();
}

function synced(target) {
  return target.locator('[data-sync-phase="synced"][data-sync-pending="0"]')
    .waitFor({ state: 'visible', timeout: 15_000 });
}

function diaryEntry(target, name) {
  return target.getByRole('button', { name: new RegExp(`^Editar ${name},`) });
}

export async function verifyConnectedDashboard(browser, baseUrl, artifactsDir) {
  const connectedContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await allowFixtureNetwork(connectedContext, baseUrl);
  await connectedContext.addInitScript((fixtureOrigin) => {
    if (window.location.origin !== fixtureOrigin) return;
    const NativeWebSocket = window.WebSocket;
    const openSockets = new Set();
    window.WebSocket = class extends NativeWebSocket {
      constructor(...args) {
        super(...args);
        openSockets.add(this);
        this.addEventListener('close', () => openSockets.delete(this), { once: true });
      }
    };
    window.disconnectFixtureSync = () => {
      for (const socket of openSockets) socket.close();
    };
  }, new URL(baseUrl).origin);
  const connected = await connectedContext.newPage();
  let peer;
  let socketCount = 0;
  connected.on('websocket', () => { socketCount += 1; });

  try {
    for (const path of ['/v2', '/v2/']) {
      await connected.goto(`${baseUrl}${path}`);
      await connected.getByRole('button', { name: 'login' }).waitFor({ state: 'visible' });
      assert.equal(await connected.getByRole('heading', { name: 'Hoy' }).count(), 0);
      assert.equal(socketCount, 0, 'Anonymous v2 opens no private data socket');
    }
    await connected.goto(`${baseUrl}/v2/?estilo=balance&ignored=1`);
    await login(connected, baseUrl, primaryIdentity);
    await connected.getByRole('heading', { name: 'Hoy' }).waitFor();
    assert.equal(new URL(connected.url()).pathname, '/v2/');
    assert.equal(new URL(connected.url()).search, '?estilo=balance');
    assert.equal(await connected.locator('#root [data-balance-style]').getAttribute('data-balance-style'), 'balance');
    await synced(connected);
    assert.ok(socketCount > 0);
    assert.equal(await connected.getByText(/vista previa.*datos de ejemplo/i).count(), 0);
    assert.equal(await connected.getByText(/macrofactor/i).count(), 0);

    peer = await connectSyncPeer({ ...peerConfig, ...primaryIdentity });
    const historical = (await peer.pull('mealLogs')).find((row) => row.id === historicalBrothId);
    assert.equal(historical.templateId, null);
    assert.equal(historical.nutritionSnapshot.canonicalUnit, 'ml');
    assert.equal(historical.entry.portionSnapshot.canonicalQuantity, 150);

    await diaryEntry(connected, 'E2E historic broth').click();
    const editor = connected.getByRole('dialog', { name: 'Editar registro' });
    await editor.getByRole('textbox', { name: 'Cantidad (taza)' }).fill('2');
    await editor.getByText(/240 kcal/).waitFor();
    await editor.getByRole('button', { name: 'Guardar cambios' }).click();
    await synced(connected);
    const edited = (await peer.pull('mealLogs')).find((row) => row.id === historicalBrothId);
    assert.equal(edited.canonicalQuantity, 300);
    assert.equal(edited.entry.enteredQuantity, 2);
    assert.equal(edited.nameSnapshot, historical.nameSnapshot);
    assert.deepEqual(edited.nutritionSnapshot, historical.nutritionSnapshot);
    assert.deepEqual(edited.entry.portionSnapshot, historical.entry.portionSnapshot);
    await connected.getByRole('button', { name: 'Editar E2E historic broth, 2 × taza' }).waitFor();

    await connected.getByRole('checkbox', { name: 'Seleccionar E2E historic broth' }).click();
    const selection = connected.getByRole('toolbar', { name: 'Acciones de selección' });
    await selection.getByRole('button', { name: 'Limpiar selección' }).click();

    await connected.getByRole('button', { name: 'Biblioteca' }).click();
    const library = connected.getByRole('list', { name: 'Alimentos de la biblioteca' });
    await library.getByRole('button', { name: 'E2E official beans', exact: true }).click();
    const official = connected.getByRole('dialog', { name: 'E2E official beans' });
    await official.getByText('Nutrición', { exact: true }).waitFor();
    await official.getByText(/Catálogo oficial · Solo lectura/).waitFor();
    assert.equal(await official.getByRole('button', { name: 'Guardar cambios' }).count(), 0);
    assert.equal(await official.getByRole('button', { name: 'Eliminar alimento' }).count(), 0);
    await official.getByRole('button', { name: 'Cerrar ficha' }).click();
    await connected.screenshot({ path: join(artifactsDir, 'v2-library.png'), fullPage: true });

    const importedTemplateId = '10000000-0000-4000-8000-000000000003';
    const importedProvenance = { provider: 'macrofactor', externalId: 'bal112-e2e-template' };
    const importedBefore = (await peer.pull('mealTemplates')).find((row) => row.id === importedTemplateId);
    assert.deepEqual(importedBefore?.provenance, importedProvenance);

    await connected.reload();
    await synced(connected);
    await connected.getByRole('button', { name: 'Biblioteca' }).click();
    await library.getByRole('button', { name: 'E2E imported ingredient', exact: true }).click();
    const legacy = connected.getByRole('dialog', { name: 'E2E imported ingredient' });
    const importedName = legacy.getByRole('textbox', { name: 'Nombre', exact: true });
    await importedName.fill('E2E imported ingredient revised');
    await legacy.getByRole('button', { name: 'Guardar cambios' }).click();
    await library.getByRole('button', { name: 'E2E imported ingredient revised', exact: true }).waitFor();
    await synced(connected);
    const importedAfter = (await peer.pull('mealTemplates')).find((row) => row.id === importedTemplateId);
    assert.equal(importedAfter?.name, 'E2E imported ingredient revised');
    assert.deepEqual(importedAfter.provenance, importedProvenance);
    assert.deepEqual(importedAfter.details, importedBefore.details);

    await connected.getByRole('button', { name: 'Crear alimento' }).click();
    const create = connected.getByRole('dialog', { name: 'Crear alimento' });
    await create.getByRole('textbox', { name: 'Nombre', exact: true }).fill(webFoodName);
    await create.getByRole('textbox', { name: 'Energía', exact: true }).fill('150');
    await create.getByRole('button', { name: 'Crear alimento' }).click();
    await library.getByRole('button', { name: webFoodName, exact: true }).waitFor();
    await synced(connected);
    const webTemplate = (await peer.pull('mealTemplates')).find((row) => row.name === webFoodName);
    assert.ok(webTemplate && !webTemplate.isOfficial && !webTemplate._deleted);

    await connected.getByRole('button', { name: 'Diario' }).click();
    await connected.getByRole('button', { name: 'Registrar alimento' }).click();
    const logPanel = connected.getByRole('complementary', { name: 'Registrar' });
    await logPanel.getByRole('searchbox', { name: 'Buscar alimento' }).fill(webFoodName);
    await logPanel.getByRole('button', { name: `Agregar ${webFoodName}` }).click();
    await logPanel.getByRole('button', { name: /^Agregar \(1\) a las/ }).click();
    await diaryEntry(connected, webFoodName).waitFor();
    await synced(connected);
    const webLog = (await peer.pull('mealLogs')).find((row) => row.nameSnapshot === webFoodName);
    assert.equal(webLog.templateId, webTemplate.id);
    assert.equal(webLog.canonicalQuantity, 100);
    assert.equal(webLog.nutritionSnapshot.nutritionPer100.calories, 150);

    await connected.getByRole('button', { name: 'Biblioteca' }).click();
    await library.getByRole('button', { name: webFoodName, exact: true }).click();
    const editFood = connected.getByRole('dialog', { name: webFoodName });
    await editFood.getByRole('textbox', { name: 'Energía', exact: true }).fill('175');
    await editFood.getByRole('button', { name: 'Guardar cambios' }).click();
    await synced(connected);
    assert.equal((await peer.pull('mealTemplates')).find((row) => row.id === webTemplate.id).details.nutritionPer100.calories, 175);
    assert.equal((await peer.pull('mealLogs')).find((row) => row.id === webLog.id).nutritionSnapshot.nutritionPer100.calories, 150);

    await connected.getByRole('button', { name: 'Resumen' }).click();
    const weight = connected.getByRole('textbox', { name: 'Peso de hoy (kg)' });
    const saveWeight = connected.getByRole('button', { name: 'Guardar peso' });
    assert.equal(await weight.inputValue(), '');
    assert.equal(await saveWeight.isDisabled(), true);
    await weight.fill('75,0');
    await connected.getByRole('button', { name: 'Sumar 0,1 kg' }).click();
    await saveWeight.click();
    await synced(connected);
    assert.deepEqual((await peer.pull('weightLogs')).map(({ weightGrams, _deleted }) => ({ weightGrams, _deleted })), [
      { weightGrams: 75100, _deleted: false },
    ]);

    await connected.getByRole('button', { name: 'Configuración' }).click();
    const calories = connected.getByRole('textbox', { name: 'Calorías (kcal)' });
    await calories.fill('2300');
    await connected.getByRole('button', { name: 'Guardar meta' }).click();
    await synced(connected);
    const [webPrefs] = await peer.pull('userPreferences');
    assert.equal(webPrefs.preferences.dailyCalorieTarget, 2300);
    assert.deepEqual(webPrefs.preferences.fixtureUnknown, { keep: 'yes' });
    assert.equal(webPrefs.preferences.diaryMacrosEnabled, true);

    const socketsBeforeReconnect = socketCount;
    await connected.evaluate(() => window.disconnectFixtureSync());
    const template = {
      id: randomUUID(),
      name: peerFoodName,
      details: {
        schemaVersion: 2,
        canonicalUnit: 'ml',
        nutritionPer100: { calories: 60, protein: 5, carbs: 4, fat: 2, fiber: 1 },
        portions: [],
        chileanSeals: [],
      },
      isOfficial: false,
      updatedAt: Date.now(),
      _deleted: false,
    };
    await peer.push('mealTemplates', template);
    const peerLog = {
      id: randomUUID(),
      templateId: template.id,
      nameSnapshot: template.name,
      nutritionSnapshot: {
        schemaVersion: template.details.schemaVersion,
        canonicalUnit: template.details.canonicalUnit,
        nutritionPer100: template.details.nutritionPer100,
      },
      canonicalQuantity: 180,
      entry: { enteredQuantity: 180 },
      consumedAt: historical.consumedAt,
      updatedAt: Date.now(),
      _deleted: false,
    };
    await peer.push('mealLogs', peerLog);
    await peer.push('userPreferences', {
      ...webPrefs,
      preferences: { ...webPrefs.preferences, dailyCalorieTarget: 2400 },
      updatedAt: Math.max(Date.now(), webPrefs.updatedAt + 1),
    });
    await connected.waitForFunction(() => [...document.querySelectorAll('label')].some((label) =>
      label.textContent.trim() === 'Calorías (kcal)' && label.control?.value === '2400',
    ));
    assert.ok(socketCount > socketsBeforeReconnect, 'The browser reconnected and received the peer update');
    await connected.getByRole('button', { name: 'Diario' }).click();
    await connected.getByRole('button', { name: `Editar ${peerFoodName}, 180 ml` }).click();
    const staleEditor = connected.getByRole('dialog', { name: 'Editar registro' });
    const staleQuantity = staleEditor.getByRole('textbox', { name: 'Cantidad (ml)' });
    await staleQuantity.fill('190');
    await peer.push('mealLogs', {
      ...peerLog,
      canonicalQuantity: 185,
      entry: { enteredQuantity: 185 },
      updatedAt: Math.max(Date.now(), peerLog.updatedAt + 1),
    });
    await connected.locator(`[aria-label="Editar ${peerFoodName}, 185 ml"]`).waitFor({ state: 'attached' });
    assert.equal(await staleQuantity.inputValue(), '190');
    await staleEditor.getByRole('button', { name: 'Guardar cambios' }).click();
    await connected.getByText(/Los datos cambiaron en otro dispositivo/).waitFor();
    assert.equal((await peer.pull('mealLogs')).find((row) => row.id === peerLog.id).canonicalQuantity, 185);
    await staleEditor.getByRole('button', { name: 'Cancelar' }).click();
    await synced(connected);
    await connected.screenshot({ path: join(artifactsDir, 'v2-diary.png'), fullPage: true });

    const socketsBeforeReload = socketCount;
    await connected.reload();
    await synced(connected);
    assert.ok(socketCount > socketsBeforeReload, 'Reload opens a fresh authenticated socket');
    await diaryEntry(connected, webFoodName).waitFor();
    await diaryEntry(connected, peerFoodName).waitFor();
    await connected.getByRole('button', { name: 'Editar E2E historic broth, 2 × taza' }).waitFor();
    assert.equal(await connected.locator('#root [data-balance-style]').getAttribute('data-balance-style'), 'balance');

    const selectWebEntry = connected.getByRole('checkbox', { name: `Seleccionar ${webFoodName}` });
    const previousDay = connected.getByRole('button', { name: 'Día anterior' });
    await selectWebEntry.click();
    await selection.getByRole('button', { name: 'Copiar a…' }).click();
    await previousDay.click();
    await selection.getByRole('button', { name: 'Copiar aquí' }).click();
    await diaryEntry(connected, webFoodName).waitFor();
    await synced(connected);
    const copy = (await peer.pull('mealLogs')).find((row) => row.nameSnapshot === webFoodName && row.id !== webLog.id);
    assert.ok(copy);
    assert.equal(copy.templateId, webLog.templateId);
    assert.deepEqual(copy.nutritionSnapshot, webLog.nutritionSnapshot);
    assert.notEqual(santiagoDate.format(copy.consumedAt), santiagoDate.format(webLog.consumedAt));

    await selectWebEntry.click();
    await selection.getByRole('button', { name: 'Mover a…' }).click();
    await previousDay.click();
    await selection.getByRole('button', { name: 'Mover aquí' }).click();
    await diaryEntry(connected, webFoodName).waitFor();
    await synced(connected);
    const moved = (await peer.pull('mealLogs')).find((row) => row.id === copy.id);
    assert.ok(moved.consumedAt < copy.consumedAt);
    assert.deepEqual(moved.nutritionSnapshot, copy.nutritionSnapshot);

    await selectWebEntry.click();
    await selection.getByRole('button', { name: 'Eliminar', exact: true }).click();
    await diaryEntry(connected, webFoodName).waitFor({ state: 'hidden' });
    await synced(connected);
    const deletedCopy = (await peer.pull('mealLogs')).find((row) => row.id === copy.id);
    assert.equal(deletedCopy._deleted, true);

    await connected.getByRole('button', { name: 'Resumen' }).click();
    await connected.getByText('Guardado hoy 75,1 kg', { exact: true }).waitFor();

    await connected.getByRole('button', { name: 'Configuración' }).click();
    assert.equal(await calories.inputValue(), '2400');
    await connected.getByRole('button', { name: 'Cerrar sesión' }).click();
    await connected.getByRole('button', { name: 'login' }).waitFor();
    assert.equal(await diaryEntry(connected, webFoodName).count(), 0);
    assert.equal(await connected.evaluate(() => localStorage.getItem('balance.dashboard.oidc-sso.v1')), null);

    await connected.goto(`${baseUrl}/v2`);
    await login(connected, baseUrl, secondaryIdentity);
    await synced(connected);
    assert.equal(new URL(connected.url()).pathname, '/v2');
    assert.equal(await connected.locator('#root [data-balance-style]').getAttribute('data-balance-style'), 'prototipo');
    assert.equal(await diaryEntry(connected, webFoodName).count(), 0);
    assert.equal(await diaryEntry(connected, peerFoodName).count(), 0);
    assert.equal(await diaryEntry(connected, 'E2E historic broth').count(), 0);
    await connected.getByRole('button', { name: 'Biblioteca' }).click();
    await library.getByRole('button', { name: 'Second private food', exact: true }).waitFor();
    assert.equal(await library.getByRole('button', { name: webFoodName, exact: true }).count(), 0);
    assert.equal(await library.getByRole('button', { name: peerFoodName, exact: true }).count(), 0);
    await connected.getByRole('button', { name: 'Configuración' }).click();
    assert.notEqual(await calories.inputValue(), '2400');
    console.log('Verified connected v2 with two browser identities and an independent legacy sync peer.');
  } catch (error) {
    await connected.screenshot({ path: join(artifactsDir, 'v2-failure.png'), fullPage: true }).catch(() => undefined);
    throw error;
  } finally {
    peer?.close();
    await connectedContext.close();
  }
}
