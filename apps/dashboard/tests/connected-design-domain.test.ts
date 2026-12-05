import assert from 'node:assert/strict';
import test from 'node:test';
import type { MealLogDoc, MealTemplateDoc } from '../src/types/meal-log.ts';
import {
  copyDiaryEntry,
  diaryEntry,
  initialConnectedState,
  moveDiaryEntry,
  projectDocuments,
  registerDiaryEntry,
  requireCurrentRevision,
  reviseDiaryEntry,
  reviseTemplate,
} from '../src/features/design-preview/state/connected-design-domain.ts';
import { dayTotals, groupsByHour } from '../src/features/design-preview/state/mock-store.ts';

const historical: MealLogDoc = {
  id: '71ee21ea-29bf-4b10-bfd9-9dcb6c85f4a6',
  templateId: '79bfc392-90a4-4fa4-8103-cbe596178304',
  nameSnapshot: 'Caldo original',
  consumedAt: Date.parse('2026-12-04T01:20:30Z'),
  updatedAt: 1_796_348_030_000,
  nutritionSnapshot: {
    schemaVersion: 2,
    canonicalUnit: 'ml',
    nutritionPer100: { calories: 40, protein: 3, carbs: 5, fat: 1, sodiumMg: 200 },
  },
  canonicalQuantity: 225,
  entry: {
    enteredQuantity: 1.5,
    portionSnapshot: { name: 'taza', portionQuantity: 2, canonicalQuantity: 300 },
  },
  provenance: { provider: 'macrofactor', externalId: 'old-meal' },
  _deleted: false,
};

const template: MealTemplateDoc = {
  id: historical.templateId!,
  name: 'Caldo renombrado',
  isOfficial: false,
  updatedAt: historical.updatedAt,
  details: {
    schemaVersion: 2,
    canonicalUnit: 'ml',
    nutritionPer100: { calories: 90, protein: 8, carbs: 11, fat: 2, fiber: null, sodiumMg: 80, extendedNutrition: { potassiumMg: 130 } },
    brand: 'Marca',
    chileanSeals: ['sodium'],
    portions: [{ id: 'portion-1', name: 'taza', portionQuantity: 2, canonicalQuantity: 300 }],
  },
  provenance: { provider: 'macrofactor', externalId: 'old-template' },
  _deleted: false,
};

test('uses frozen diary data when a template is renamed, missing or deleted', () => {
  for (const mealTemplates of [new Map(), new Map([[template.id, template]]), new Map([[template.id, { ...template, _deleted: true }]])]) {
    const projected = projectDocuments({
      mealLogs: new Map([[historical.id, historical]]),
      mealTemplates,
      weightLogs: new Map(),
      userPreferences: new Map(),
    });
    const state = { ...initialConnectedState('system'), ...projected };
    const [entry] = state.entries;
    assert.equal(entry.historicalFood?.name, 'Caldo original');
    assert.equal(entry.historicalFood?.unit, 'ml');
    assert.equal(entry.portion?.grams, 150);
    assert.equal(entry.enteredQuantity, 1.5);
    assert.equal(entry.dateId, '2026-12-03');
    assert.equal(entry.time, '22:20');
    assert.deepEqual(dayTotals(state, '2026-12-03'), { kcal: 90, protein: 6.75, carbs: 11.25, fat: 2.25, fiber: 0 });
  }
});

test('editing keeps exact time and snapshot ratio, and copy has a new identity without provenance', () => {
  const entry = diaryEntry(historical);
  const updated = reviseDiaryEntry(historical, { grams: 300, time: entry.time, portion: entry.portion });
  assert.equal(updated.consumedAt, historical.consumedAt);
  assert.equal(updated.canonicalQuantity, 300);
  assert.equal(updated.entry.enteredQuantity, 2);
  assert.equal(updated.entry.portionSnapshot, historical.entry.portionSnapshot);
  assert.equal(updated.nutritionSnapshot, historical.nutritionSnapshot);
  assert.equal(updated.provenance, historical.provenance);
  const plain = reviseDiaryEntry(updated, { grams: 275, time: '20:00' });
  assert.deepEqual(plain.entry, { enteredQuantity: 275 });
  const moved = moveDiaryEntry(historical, '2026-12-06', '14:00');
  const copied = copyDiaryEntry(historical, '2026-12-06', '14:00');
  assert.equal(moved.id, historical.id);
  assert.equal(new Date(moved.consumedAt).toISOString(), '2026-12-06T17:00:00.000Z');
  assert.equal(copied.consumedAt, moved.consumedAt);
  assert.notEqual(copied.id, historical.id);
  assert.deepEqual(copied.copySource, { id: historical.id, updatedAt: historical.updatedAt });
  assert.equal(copied.provenance, undefined);
});

test('registers canonical units and preserves template metadata when editing fields', () => {
  const projected = projectDocuments({
    mealLogs: new Map(),
    mealTemplates: new Map([[template.id, template]]),
    weightLogs: new Map(),
    userPreferences: new Map(),
  });
  const [food] = projected.foods;
  const staged = { foodId: template.id, grams: 150, portionLabel: 'taza', portion: food.portions[0] };
  const registered = registerDiaryEntry(template, staged, historical.consumedAt);
  assert.equal(registered.nameSnapshot, template.name);
  assert.equal(registered.canonicalQuantity, 150);
  assert.equal(registered.entry.enteredQuantity, 1);
  assert.equal(registered.entry.portionSnapshot?.portionQuantity, 2);
  assert.equal(registered.entry.portionSnapshot?.canonicalQuantity, 300);
  assert.equal(registered.entry.portionSnapshot?.portionId, 'portion-1');
  const changed = { ...template, details: { ...template.details, portions: [] } };
  assert.throws(() => registerDiaryEntry(changed, staged, historical.consumedAt), /cambió en la biblioteca/);

  const edited = reviseTemplate({ ...food, name: 'Otro nombre' }, template);
  assert.equal(edited.id, template.id);
  assert.equal(edited.provenance, template.provenance);
  assert.deepEqual(edited.details, template.details);
});

test('retains Santiago meal order while the wall clock repeats an hour', () => {
  const first = diaryEntry({ ...historical, id: 'first', consumedAt: Date.parse('2026-04-05T02:45:00Z') });
  const second = diaryEntry({ ...historical, id: 'second', consumedAt: Date.parse('2026-04-05T03:15:00Z') });
  assert.equal(first.dateId, second.dateId);
  assert.ok(first.time > second.time);
  const state = { ...initialConnectedState('system'), entries: [second, first] };
  assert.deepEqual(groupsByHour(state, first.dateId).map((group) => group.entries[0].id), ['first', 'second']);
});

test('projects canonical grams, tombstones and shared preference keys', () => {
  const projected = projectDocuments({
    mealLogs: new Map([['deleted', { ...historical, _deleted: true }]]),
    mealTemplates: new Map(),
    weightLogs: new Map([['2026-12-03', { id: '2026-12-03', weightGrams: 75400, updatedAt: 1, _deleted: false }]]),
    userPreferences: new Map([['12', { id: 12, preferences: {
      dailyCalorieTarget: 2410, weightTrackingEnabled: false, diaryMacrosEnabled: true, dashboardGoals: { protein: 100 },
    }, updatedAt: 1, _deleted: false }]]),
  });
  assert.deepEqual(projected.weights, [{ dateId: '2026-12-03', kg: 75.4, revision: 1 }]);
  assert.deepEqual(projected.entries, []);
  assert.equal(projected.weightTracking, false);
  assert.equal(projected.diaryMacros, true);
  assert.equal(projected.goals.kcal, 2410);
  assert.equal(projected.goals.protein, 100);
});

test('a stale editor must not apply its draft against newer confirmed documents', () => {
  const entry = diaryEntry(historical);
  assert.doesNotThrow(() => requireCurrentRevision(entry.revision, historical.updatedAt));
  assert.throws(() => requireCurrentRevision(entry.revision, historical.updatedAt + 1), /Vuelve a abrir el editor/);
  assert.throws(() => requireCurrentRevision(entry.revision, undefined), /Vuelve a abrir el editor/);
});
