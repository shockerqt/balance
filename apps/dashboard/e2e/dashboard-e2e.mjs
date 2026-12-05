import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173';
const artifactsDir = process.env.E2E_ARTIFACTS_DIR ?? 'e2e-artifacts';

await mkdir(artifactsDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext();
await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
const page = await context.newPage();
let failed = false;

async function visibleText(text) {
  await page.getByText(text, { exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
}

async function verifyDesignPreview() {
  const previewContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const preview = await previewContext.newPage();
  const unexpectedRequests = [];
  const origin = new URL(baseUrl).origin;

  try {
    await preview.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
        return route.abort();
      }

      const isPreviewDocument = request.isNavigationRequest()
        && (url.pathname === '/v2' || url.pathname === '/v2/');
      const isStaticAsset = /^(?:\/releases\/[a-f0-9]+)?\/assets\/.+\.(?:js|css)$/.test(url.pathname)
        && ['script', 'stylesheet'].includes(request.resourceType());
      if (url.origin === origin && (isPreviewDocument || isStaticAsset)) {
        return route.continue();
      }

      unexpectedRequests.push(`${request.method()} ${url.href}`);
      return route.abort();
    });
    await preview.routeWebSocket('**/*', (socket) => {
      unexpectedRequests.push(socket.url());
      return socket.close();
    });

    for (const path of ['/v2', '/v2/']) {
      await preview.goto(`${baseUrl}${path}`);
      await preview.getByRole('heading', { name: 'Hoy' }).waitFor();
      assert.equal(await preview.locator('#root [data-balance-style]').getAttribute('data-balance-style'), 'prototipo');
    }
    await preview.getByText('Vista previa · Datos de ejemplo', { exact: true }).waitFor();
    await preview.screenshot({ path: join(artifactsDir, 'v2-diary.png'), fullPage: true });

    const exampleMeal = preview.getByRole('button', { name: 'Editar Avena en hojuelas, 60 g' });
    await exampleMeal.click();
    const editor = preview.getByRole('dialog', { name: 'Editar registro' });
    await editor.getByRole('textbox', { name: 'Cantidad (g)' }).fill('75');
    await editor.getByRole('button', { name: 'Guardar cambios' }).click();
    await preview.getByRole('button', { name: 'Editar Avena en hojuelas, 75 g' }).waitFor();

    await preview.getByRole('checkbox', { name: 'Seleccionar Avena en hojuelas' }).click();
    const selection = preview.getByRole('toolbar', { name: 'Acciones de selección' });
    await selection.waitFor();
    await selection.getByRole('button', { name: 'Limpiar selección' }).click();

    await preview.getByRole('button', { name: 'Biblioteca' }).click();
    const library = preview.getByRole('list', { name: 'Alimentos de la biblioteca' });
    await library.getByRole('button', { name: 'Palta', exact: true }).click();
    const foodSheet = preview.getByRole('dialog', { name: 'Palta' });
    await foodSheet.getByText('Nutrición', { exact: true }).waitFor();
    await preview.screenshot({ path: join(artifactsDir, 'v2-library.png'), fullPage: true });
    await foodSheet.getByRole('button', { name: 'Cerrar ficha' }).click();

    await preview.getByRole('button', { name: 'Configuración' }).click();
    await preview.getByRole('group', { name: 'Estilo visual' }).getByRole('button', { name: 'Balance', exact: true }).click();
    assert.equal(new URL(preview.url()).searchParams.get('estilo'), 'balance');
    await preview.reload();
    await exampleMeal.waitFor();
    assert.equal(await preview.locator('#root [data-balance-style]').getAttribute('data-balance-style'), 'balance');
    assert.equal(await preview.getByRole('button', { name: 'login' }).count(), 0);

    const storage = await preview.evaluate(() => ({
      local: Object.keys(window.localStorage),
      session: Object.keys(window.sessionStorage),
    }));
    assert.deepEqual(storage, { local: ['balance.design.appearance'], session: [] });
    assert.deepEqual(unexpectedRequests, []);
  } catch (error) {
    await preview.screenshot({ path: join(artifactsDir, 'v2-failure.png'), fullPage: true }).catch(() => undefined);
    throw error;
  } finally {
    await previewContext.close();
  }
}

try {
  await verifyDesignPreview();

  await page.goto(`${baseUrl}/`);
  assert.equal(await page.locator('[data-balance-style]').count(), 0);
  await page.getByRole('button', { name: 'login' }).click();

  await page.locator('#username').fill('e2e');
  await page.locator('#password').fill('e2e-password');
  await page.locator('#kc-login').click();

  await visibleText('e2e@balance.test');
  await visibleText('E2E oats');
  await visibleText('100 g');
  await visibleText('synced');

  const durableStorage = await page.evaluate(() => ({
    local: Object.fromEntries(Object.entries(window.localStorage)),
    session: Object.fromEntries(Object.entries(window.sessionStorage)),
  }));
  assert.deepEqual(durableStorage.local, { 'balance.dashboard.oidc-sso.v1': '1' });
  assert.deepEqual(durableStorage.session, {});

  const row = page.getByText('E2E oats', { exact: true }).locator('..');
  await row.getByText('100 g', { exact: true }).click();
  const quantity = page.getByRole('textbox', { name: 'Edit quantity' });
  await quantity.fill('150');
  await quantity.press('Enter');
  await visibleText('150 g');
  await visibleText('synced');

  await page.reload();
  await visibleText('e2e@balance.test');
  await visibleText('E2E oats');
  await visibleText('150 g');
  await visibleText('synced');

  const historicalRow = page.getByText('E2E historic spoon', { exact: true }).locator('..');
  await historicalRow.getByText('5 cucharada', { exact: true }).click();
  await quantity.fill('1');
  await quantity.press('Enter');
  await visibleText('1 cucharada');
  await visibleText('synced');
  await page.reload();
  await visibleText('1 cucharada');
  await visibleText('synced');
  // 1/5 of 30 g = 6 g; at 400 kcal/100 g the historical row is 24 kcal.
  await historicalRow.getByText('24', { exact: true }).waitFor({ state: 'visible' });

  await page.getByLabel('Balance terminal food log').focus();
  await page.keyboard.press('a');
  const librarySearch = page.getByRole('textbox', { name: 'Search food library' });
  await librarySearch.fill('E2E oats');
  await librarySearch.press('Enter');
  await page.getByText('E2E oats', { exact: true }).nth(1).waitFor({ state: 'visible' });
  await visibleText('synced');
  await page.reload();
  await page.getByText('E2E oats', { exact: true }).nth(1).waitFor({ state: 'visible' });
  await visibleText('100 g');
  await visibleText('150 g');
  await visibleText('1 cucharada');
  await visibleText('synced');
  await page.screenshot({ path: join(artifactsDir, 'shared-domain-smoke.png'), fullPage: true });

  await page.getByRole('button', { name: 'logout' }).click();
  await page.getByRole('button', { name: 'login' }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.localStorage.getItem('balance.dashboard.oidc-sso.v1')), null);

  await page.goto(`${baseUrl}/?code=bogus&state=bogus`);
  await page.getByText('Invalid OIDC callback: missing transaction', { exact: true })
    .waitFor({ state: 'visible', timeout: 10_000 });
} catch (error) {
  failed = true;
  await page.screenshot({ path: join(artifactsDir, 'failure.png'), fullPage: true }).catch(() => undefined);
  throw error;
} finally {
  await context.tracing.stop(failed ? { path: join(artifactsDir, 'trace.zip') } : undefined);
  await browser.close();
}
