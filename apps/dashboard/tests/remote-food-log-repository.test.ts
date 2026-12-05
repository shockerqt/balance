import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteFoodLogRepository } from '../src/features/food-log/services/remote-food-log-repository.ts';
import type { DashboardServiceConfig } from '../src/services/config.ts';

const config: DashboardServiceConfig = {
  apiBaseUrl: 'https://balance.example/api', wsSyncUrl: 'wss://balance.example/api/ws/sync/application',
  oidcIssuer: 'https://auth.example', oidcClientId: 'dashboard', oidcRedirectUri: 'https://balance.example/', wsAuthMode: 'application',
};
class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: Socket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  url: string;
  protocols: string[];
  constructor(url: string, protocols: string[]) { this.url = url; this.protocols = protocols; Socket.instances.push(this); }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  emit(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
function setup() {
  Socket.instances = [];
  Object.assign(globalThis, { WebSocket: Socket, window: { setTimeout, clearTimeout } });
  let updates = 0;
  const repository = new RemoteFoodLogRepository({ onMealLogs() { updates++; }, onMealTemplates() { updates++; }, onState() {} }, config);
  return { repository, updates: () => updates };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('application socket keeps bearer out of protocols and gates all sync until exact ACK', async () => {
  const { repository } = setup();
  repository.connect('access-one');
  const socket = Socket.instances[0]!;
  assert.deepEqual(socket.protocols, ['balance']);
  socket.open();
  assert.deepEqual(socket.sent, [{ event: 'authenticate', accessToken: 'access-one' }]);
  for (const invalid of [null, [], { event: 'authenticated', extra: true }, { event: 'pull_response' }, { event: 'error' }]) socket.emit(invalid);
  await settle();
  assert.equal(socket.sent.length, 1);
  socket.emit({ event: 'authenticated' });
  assert.equal(socket.sent.filter((frame) => frame.event === 'pull').length, 2);
  for (const frame of socket.sent.filter((frame) => frame.event === 'pull')) socket.emit({ event: 'pull_response', requestId: frame.requestId, collection: frame.collection, documents: [] });
  await settle();
  assert.equal(repository.getState().phase, 'synced');
  repository.disconnect();
});

test('token replacement and disconnect fence late socket ACK and resolved pull callbacks', async () => {
  const { repository, updates } = setup();
  repository.connect('old-token');
  const old = Socket.instances[0]!;
  old.open();
  repository.connect('new-token');
  const next = Socket.instances[1]!;
  old.emit({ event: 'authenticated' });
  assert.equal(old.sent.length, 1);
  next.open();
  assert.deepEqual(next.sent, [{ event: 'authenticate', accessToken: 'new-token' }]);
  next.emit({ event: 'authenticated' });
  for (const frame of next.sent.filter((frame) => frame.event === 'pull')) next.emit({ event: 'pull_response', requestId: frame.requestId, collection: frame.collection, documents: [] });
  // Responses have resolved promises, but their continuations have not executed.
  repository.disconnect();
  await settle();
  assert.equal(updates(), 0);
  assert.notEqual(repository.getState().phase, 'synced');
});

test('application authentication timeout closes and never sends sync', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { repository } = setup();
  repository.connect('token');
  const socket = Socket.instances[0]!;
  socket.open();
  context.mock.timers.tick(12_000);
  assert.equal(socket.readyState, 3);
  assert.equal(socket.sent.length, 1);
  repository.disconnect();
});

test('legacy transport remains default and begins existing sync on open', () => {
  setup();
  const repository = new RemoteFoodLogRepository({ onMealLogs() {}, onMealTemplates() {}, onState() {} }, { ...config, wsAuthMode: undefined });
  repository.connect('legacy-token');
  const socket = Socket.instances[0]!;
  assert.deepEqual(socket.protocols, ['balance', 'balance.bearer.legacy-token']);
  socket.open();
  assert.equal(socket.sent.filter((frame) => frame.event === 'pull').length, 2);
  repository.disconnect();
});

function pullResponse(socket: Socket, frame: Record<string, unknown>, documents: Array<{ id: string | number; updatedAt: number }> = [], hasMoreDocuments = false) {
  const last = documents.at(-1);
  socket.emit({
    event: 'pull_response', requestId: frame.requestId, collection: frame.collection, documents,
    checkpoint: last ? { id: String(last.id), updatedAt: last.updatedAt } : null,
    hasMoreDocuments,
  });
}

function pushResponse(socket: Socket, frame: Record<string, unknown>, payload = {}) {
  socket.emit({
    event: 'push_response', requestId: frame.requestId, collection: frame.collection, conflicts: [], rejections: [],
    ...payload,
  });
}

function latest(socket: Socket, event: 'pull' | 'push', collection: string) {
  const frame = socket.sent.findLast((entry) => entry.event === event && entry.collection === collection);
  assert.ok(frame, `expected ${collection} ${event}`);
  return frame;
}

function connectedSetup(reconcileFromStart = true) {
  const history: Array<[string, unknown]> = [];
  Socket.instances = [];
  Object.assign(globalThis, { WebSocket: Socket, window: { setTimeout, clearTimeout } });
  const repository = new RemoteFoodLogRepository({
    reconcileFromStart,
    onMealTemplates: (documents) => history.push(['templates', documents]),
    onMealLogs: (documents) => history.push(['diary', documents]),
    onWeightLogs: (documents) => history.push(['weights', documents]),
    onUserPreferences: (documents) => history.push(['preferences', documents]),
    onWriteSettled: (result) => history.push(['settled', result]),
    onState() {},
  }, config);

  async function open(token: string, account: number, collections: Record<string, Array<{ id: string | number; updatedAt: number }>> = {}) {
    repository.connect(token, account);
    const socket = Socket.instances.at(-1)!;
    socket.open();
    assert.deepEqual(socket.sent, [{ event: 'authenticate', accessToken: token }]);
    socket.emit({ event: 'authenticated' });
    const pulls = socket.sent.filter((frame) => frame.event === 'pull');
    assert.deepEqual(pulls.map((frame) => frame.collection).sort(), ['mealLogs', 'mealTemplates', 'userPreferences', 'weightLogs']);
    for (const frame of pulls) pullResponse(socket, frame, collections[String(frame.collection)]);
    await settle();
    return socket;
  }

  return { repository, history, open };
}

const weight = { id: '2026-06-18', weightGrams: 72_600, updatedAt: 20, _deleted: false };
const preferences = {
  id: 45,
  preferences: {
    dailyCalorieTarget: 2100,
    weightTrackingEnabled: true,
    diaryMacrosEnabled: 'legacy',
    extra: { keep: 'mobile' },
  },
  updatedAt: 30,
  _deleted: false,
};
const template = {
  id: '01010101-0101-4101-8101-010101010101',
  name: 'Personal template',
  details: {
    schemaVersion: 2 as const,
    canonicalUnit: 'g' as const,
    nutritionPer100: { calories: 200, protein: 10, carbs: 25, fat: 7 },
    portions: [],
  },
  isOfficial: false,
  provenance: null,
  updatedAt: 40,
  _deleted: false,
};

test('publishes a canonical write before settling it and keeps optional preference fields', async () => {
  const { repository, history, open } = connectedSetup();
  try {
    const socket = await open('token', 45, { userPreferences: [preferences] });
    assert.equal(repository.getState().phase, 'synced');
    assert.deepEqual(history.find(([event]) => event === 'preferences'), ['preferences', [preferences]]);
    const edited = { ...preferences, preferences: { ...preferences.preferences, dailyCalorieTarget: 2200 }, updatedAt: 31 };
    repository.pushUserPreferences([edited]);
    const push = latest(socket, 'push', 'userPreferences');
    assert.deepEqual(push.rows, [{ newDocumentState: edited }]);
    pushResponse(socket, push);
    await settle();
    assert.equal(repository.getState().pending, 1);
    assert.equal(repository.getState().phase, 'syncing');
    assert.equal(history.some(([event]) => event === 'settled'), false);
    const readback = latest(socket, 'pull', 'userPreferences');
    assert.deepEqual(readback.checkpoint, { id: '45', updatedAt: 30 });
    pullResponse(socket, readback, [edited]);
    await settle();
    assert.deepEqual(history.slice(-2), [
      ['preferences', [edited]],
      ['settled', { collection: 'userPreferences', id: '45', updatedAt: 31, status: 'accepted' }],
    ]);
    assert.equal(repository.getState().pending, 0);
    assert.equal(repository.getState().phase, 'synced');
  } finally {
    repository.disconnect();
  }
});

test('rejects one write without losing the next collection and keeps the rejection visible', async () => {
  const { repository, history, open } = connectedSetup();
  try {
    const socket = await open('token', 45);
    repository.pushMealTemplates([template]);
    repository.pushWeightLogs([weight]);
    const push = latest(socket, 'push', 'mealTemplates');
    pushResponse(socket, push, { rejections: [{ index: 0, code: 'invalid_document', message: 'Template rejected' }] });
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'mealTemplates'));
    await settle();
    const weightPush = latest(socket, 'push', 'weightLogs');
    assert.deepEqual(weightPush.rows, [{ newDocumentState: weight }]);
    pushResponse(socket, weightPush);
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'weightLogs'), [weight]);
    await settle();
    assert.deepEqual(history.filter(([event]) => event === 'settled'), [
      ['settled', { collection: 'mealTemplates', id: template.id, updatedAt: 40, status: 'rejected', message: 'Template rejected' }],
      ['settled', { collection: 'weightLogs', id: weight.id, updatedAt: 20, status: 'accepted' }],
    ]);
    assert.equal(repository.getState().pending, 0);
    assert.equal(repository.getState().phase, 'error');
    assert.equal(repository.getState().error, 'Template rejected');
  } finally {
    repository.disconnect();
  }
});

test('replays exactly the pending revision on renewal and fences queued writes across accounts', async () => {
  const { repository, history, open } = connectedSetup();
  try {
    const first = await open('first', 45);
    repository.pushWeightLogs([weight]);
    const attempt = latest(first, 'push', 'weightLogs');

    const renewed = await open('renewed', 45, { weightLogs: [weight] });
    pushResponse(first, attempt);
    const retry = latest(renewed, 'push', 'weightLogs');
    assert.deepEqual(retry.rows, attempt.rows);
    pushResponse(renewed, retry, { conflicts: [weight] }); // The first socket had already committed the same revision.
    await settle();
    pullResponse(renewed, latest(renewed, 'pull', 'weightLogs'));
    await settle();
    assert.deepEqual(history.filter(([event]) => event === 'settled'), [
      ['settled', { collection: 'weightLogs', id: weight.id, updatedAt: 20, status: 'accepted' }],
    ]);

    repository.pushUserPreferences([preferences]);
    const abandoned = latest(renewed, 'push', 'userPreferences');
    const isolated = await open('other-account', 89);
    pushResponse(renewed, abandoned);
    await settle();
    assert.equal(isolated.sent.some((frame) => frame.event === 'push'), false);
    assert.equal(repository.getState().pending, 0);
    assert.deepEqual(history.filter(([event]) => event === 'preferences').at(-1), ['preferences', []]);
    assert.equal(history.filter(([event]) => event === 'settled').length, 1);
  } finally {
    repository.disconnect();
  }
});

test('replays peer invalidations, including rows behind the checkpoint and changes during the pull', async () => {
  const { repository, history, open } = connectedSetup();
  try {
    const frontier = { ...weight, id: '2026-06-19', updatedAt: 30 };
    const socket = await open('token', 45, { weightLogs: [frontier] });
    const peerChanged = () => socket.emit({ event: 'collection_changed', collection: 'weightLogs' });
    peerChanged();
    const first = latest(socket, 'pull', 'weightLogs');
    assert.equal(first.checkpoint, null);
    peerChanged();
    pullResponse(socket, first, [weight, frontier]);
    await settle();
    const second = latest(socket, 'pull', 'weightLogs');
    assert.notEqual(second.requestId, first.requestId);
    assert.equal(second.checkpoint, null);
    const next = { ...weight, weightGrams: 73_000, updatedAt: 21 };
    pullResponse(socket, second, [next, frontier]);
    await settle();
    assert.deepEqual(history.filter(([event]) => event === 'weights').slice(-2), [
      ['weights', [weight, frontier]], ['weights', [next, frontier]],
    ]);
  } finally {
    repository.disconnect();
  }
});

test('pulls a complete readback for a committed write that sorts behind the previous frontier', async () => {
  const { repository, history, open } = connectedSetup();
  try {
    const frontier = { ...weight, id: '2026-06-19', updatedAt: 30 };
    const socket = await open('token', 45, { weightLogs: [frontier] });
    repository.pushWeightLogs([weight]);
    pushResponse(socket, latest(socket, 'push', 'weightLogs'));
    await settle();
    const incremental = latest(socket, 'pull', 'weightLogs');
    assert.deepEqual(incremental.checkpoint, { id: frontier.id, updatedAt: frontier.updatedAt });
    pullResponse(socket, incremental);
    await settle();
    const full = latest(socket, 'pull', 'weightLogs');
    assert.notEqual(full.requestId, incremental.requestId);
    assert.equal(full.checkpoint, null);
    pullResponse(socket, full, [weight, frontier]);
    await settle();
    assert.deepEqual(history.slice(-2), [
      ['weights', [weight, frontier]],
      ['settled', { collection: 'weightLogs', id: weight.id, updatedAt: 20, status: 'accepted' }],
    ]);
  } finally {
    repository.disconnect();
  }
});

test('applies valid rows after an unreadable page and reports partial history on the connected dashboard', async () => {
  const { repository, history } = connectedSetup();
  try {
    repository.connect('token', 45);
    const socket = Socket.instances[0]!;
    socket.open();
    socket.emit({ event: 'authenticated' });
    const pulls = socket.sent.filter((frame) => frame.event === 'pull');
    for (const frame of pulls) {
      if (frame.collection === 'weightLogs') {
        pullResponse(socket, frame, [{ id: '2026-06-17', updatedAt: 19 }], true);
      } else {
        pullResponse(socket, frame);
      }
    }
    await settle();
    const second = latest(socket, 'pull', 'weightLogs');
    assert.deepEqual(second.checkpoint, { id: '2026-06-17', updatedAt: 19 });
    pullResponse(socket, second, [weight]);
    await settle();
    assert.deepEqual(history.filter(([event]) => event === 'weights'), [['weights', [weight]]]);
    assert.equal(repository.getState().ready, true);
    assert.equal(repository.getState().phase, 'error');
    assert.match(repository.getState().error ?? '', /could not be read.*weightLogs/);
    assert.equal(repository.isCollectionPartial('weightLogs'), true);
    assert.equal(repository.isCollectionPartial('userPreferences'), false);

    repository.pushUserPreferences([preferences]);
    assert.ok(latest(socket, 'push', 'userPreferences'));
  } finally {
    repository.disconnect();
  }
});

test('rejects empty continuation pages without applying their advertised checkpoint', async () => {
  const { repository, open } = connectedSetup(false);
  try {
    const socket = await open('first', 45, { weightLogs: [weight] });
    socket.emit({ event: 'collection_changed', collection: 'weightLogs' });
    const first = latest(socket, 'pull', 'weightLogs');
    socket.emit({
      event: 'pull_response', requestId: first.requestId, collection: first.collection, documents: [],
      checkpoint: { id: '2026-06-18', updatedAt: 999 }, hasMoreDocuments: true,
    });
    await settle();
    assert.match(repository.getState().error ?? '', /Empty weightLogs sync page/);

    repository.connect('renewed', 45);
    const renewed = Socket.instances.at(-1)!;
    renewed.open();
    renewed.emit({ event: 'authenticated' });
    const subsequent = latest(renewed, 'pull', 'weightLogs');
    assert.deepEqual(subsequent.checkpoint, { id: weight.id, updatedAt: weight.updatedAt });
  } finally {
    repository.disconnect();
  }
});

function diaryDocument(id: string, templateId = template.id, updatedAt = 60) {
  return {
    id, templateId, nameSnapshot: template.name,
    nutritionSnapshot: {
      schemaVersion: 2 as const, canonicalUnit: 'g' as const,
      nutritionPer100: template.details.nutritionPer100,
    },
    canonicalQuantity: 50, entry: { enteredQuantity: 50 }, consumedAt: 10,
    updatedAt, _deleted: false,
  };
}

test('unavailable template does not block other diary rows or duplicate earlier writes', async () => {
  const { repository, history, open } = connectedSetup();
  const existing = diaryDocument('confirmed', template.id, 60);
  const deletedTemplate = { ...template, id: '02020202-0202-4202-8202-020202020202', _deleted: true, updatedAt: 50 };
  const removed = diaryDocument('removed', deletedTemplate.id, 61);
  const later = diaryDocument('later', template.id, 62);
  try {
    const socket = await open('first', 45, { mealTemplates: [template] });
    repository.pushMealLogs([existing, removed, later]);
    const first = latest(socket, 'push', 'mealLogs');
    socket.emit({ event: 'sync_error', requestId: first.requestId, error: { code: 'database_error', message: 'Database operation failed' } });
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'mealLogs'), [existing]);
    pullResponse(socket, latest(socket, 'pull', 'mealTemplates'), [template, deletedTemplate]);
    await settle();

    const afterRecovery = latest(socket, 'push', 'mealLogs');
    assert.notEqual(afterRecovery.requestId, first.requestId);
    assert.deepEqual(afterRecovery.rows, [{ newDocumentState: existing }, { newDocumentState: later }]);
    pushResponse(socket, afterRecovery, { conflicts: [existing] });
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'mealLogs'), [later]);
    await settle();

    assert.deepEqual(history.filter(([event]) => event === 'settled').map(([, result]) => {
      const { id, status } = result as { id: string; status: string };
      return [id, status];
    }), [['removed', 'rejected'], ['confirmed', 'accepted'], ['later', 'accepted']]);
    assert.equal(repository.getState().pending, 0);
  } finally {
    repository.disconnect();
  }
});

test('terminal can submit a new valid diary write after a per-row rejection', async () => {
  const { repository } = setup();
  try {
    repository.connect('terminal-token');
    const socket = Socket.instances[0]!;
    socket.open();
    socket.emit({ event: 'authenticated' });
    for (const frame of socket.sent.filter((entry) => entry.event === 'pull')) pullResponse(socket, frame);
    await settle();

    repository.pushMealLogs([diaryDocument('rejected')]);
    pushResponse(socket, latest(socket, 'push', 'mealLogs'), { rejections: [{ index: 0, message: 'The source changed' }] });
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'mealLogs'));
    await settle();
    assert.equal(repository.getState().phase, 'synced');

    const next = diaryDocument('accepted');
    repository.pushMealLogs([next]);
    pushResponse(socket, latest(socket, 'push', 'mealLogs'));
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'mealLogs'), [next]);
    await settle();
    assert.equal(repository.getState().pending, 0);
    assert.equal(repository.getState().phase, 'synced');
  } finally {
    repository.disconnect();
  }
});

test('accepts canonical template defaults on readback and detects a different value at the same revision', async () => {
  const { repository, history, open } = connectedSetup();
  try {
    const socket = await open('token', 45);
    repository.pushMealTemplates([{
      ...template,
      details: {
        ...template.details,
        nutritionPer100: { ...template.details.nutritionPer100, extendedNutrition: {} },
      },
    }]);
    pushResponse(socket, latest(socket, 'push', 'mealTemplates'));
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'mealTemplates'), [{
      ...template, details: { ...template.details, chileanSeals: [] },
    }]);
    await settle();

    const updatedWeight = { ...weight, weightGrams: 74_000 };
    repository.pushWeightLogs([updatedWeight]);
    pushResponse(socket, latest(socket, 'push', 'weightLogs'));
    await settle();
    pullResponse(socket, latest(socket, 'pull', 'weightLogs'), [weight]);
    await settle();

    assert.deepEqual(history.filter(([event]) => event === 'settled').map(([, result]) => {
      const { collection, status } = result as { collection: string; status: string };
      return [collection, status];
    }), [['mealTemplates', 'accepted'], ['weightLogs', 'conflict']]);
    assert.equal(repository.getState().pending, 0);
  } finally {
    repository.disconnect();
  }
});
