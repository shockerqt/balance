import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, weekOf } from '../src/features/design-preview/state/dates.ts';
import { createMockState } from '../src/features/design-preview/state/mock-data.ts';
import {
  dayTotals,
  designReducer,
  entryNutrition,
  groupsByHour,
  parseAppearance,
  resolveScheme,
  searchFoods,
  sortFoods,
  summarize,
  type DesignAction,
  type DesignState,
} from '../src/features/design-preview/state/mock-store.ts';

const today = '2026-12-04';

function run(state: DesignState, ...actions: DesignAction[]): DesignState {
  return actions.reduce(designReducer, state);
}

test('mock state starts on today with grouped meals', () => {
  const state = createMockState(today);
  assert.equal(state.dateId, today);
  const groups = groupsByHour(state, today);
  assert.deepEqual(groups.map((group) => group.time), ['08:10', '13:30', '17:00']);
  for (const group of groups) {
    for (const key of ['kcal', 'protein', 'carbs', 'fat', 'fiber'] as const) {
      assert.equal(group.totals[key], group.entries.reduce((sum, entry) => sum + entryNutrition(state, entry)[key], 0));
    }
  }
  assert.ok(dayTotals(state, today).kcal > 0);
});

test('week strip is Monday-first', () => {
  const week = weekOf(today);
  assert.equal(week.length, 7);
  assert.equal(week[0], '2026-11-30');
  assert.equal(week[6], '2026-12-06');
});

test('date navigation carries selected IDs and restores them on return', () => {
  const start = createMockState(today);
  const entryId = groupsByHour(start, today)[0].entries[0].id;
  const state = run(start, { type: 'toggleEntry', entryId }, { type: 'shiftDate', days: -1 });
  assert.equal(state.dateId, addDays(today, -1));
  assert.deepEqual(state.selection, [entryId]);
  const returned = run(state, { type: 'selectDate', dateId: today });
  assert.deepEqual(returned.selection, [entryId]);
  const copied = run(state, { type: 'copySelected', toDateId: state.dateId, time: '09:15' });
  assert.ok(groupsByHour(copied, state.dateId).some((group) => group.time === '09:15'));
  assert.deepEqual(copied.selection, []);
});

test('editing a diary entry keeps its identity and day and recalculates the logged totals', () => {
  const start = createMockState(today);
  const first = groupsByHour(start, today)[0].entries[0];
  const edit = { type: 'editEntry', entryId: first.id, grams: 120, time: '09:15', portionLabel: '120 g' } as const;
  const edited = designReducer(start, edit);
  assert.equal(edited.entries.length, start.entries.length);
  assert.equal(edited.entries.find((entry) => entry.id === first.id)?.dateId, today);
  assert.equal(groupsByHour(edited, today).find((group) => group.time === '09:15')?.entries[0].grams, 120);
  assert.ok(dayTotals(edited, today).kcal > dayTotals(start, today).kcal);
  assert.equal(designReducer(start, { ...edit, grams: 0 }), start);
  assert.equal(designReducer(start, { ...edit, time: '26:10' }), start);
});

test('batch copy, move and delete operate on selected entries', () => {
  const start = createMockState(today);
  const [first, second] = groupsByHour(start, today)[0].entries;
  const target = addDays(today, 1);
  const select = [
    { type: 'toggleEntry', entryId: first.id },
    { type: 'toggleEntry', entryId: second.id },
  ] as const;

  const copied = run(start, ...select, { type: 'copySelected', toDateId: target });
  assert.equal(groupsByHour(copied, target)[0].entries.length, 2);
  assert.equal(copied.entries.length, start.entries.length + 2);
  assert.deepEqual(copied.selection, []);

  const moved = run(start, ...select, { type: 'moveSelected', toDateId: target });
  assert.equal(moved.entries.length, start.entries.length);
  assert.ok(moved.entries.filter((entry) => entry.dateId === target).length === 2);

  const deleted = run(start, ...select, { type: 'deleteSelected' });
  assert.equal(deleted.entries.length, start.entries.length - 2);
  assert.ok(!deleted.entries.some((entry) => entry.id === first.id));
});

test('staging, portion adjust and commit add entries at the chosen time', () => {
  const start = createMockState(today);
  const state = run(
    start,
    { type: 'toggleStaged', foodId: 'arandanos' },
    { type: 'toggleStaged', foodId: 'yogur-griego' },
    { type: 'adjustStaged', foodId: 'arandanos', grams: 120, portionLabel: '120 g' },
    { type: 'setLogTime', time: '18:30' },
    { type: 'commitStaging', nowTime: '17:05' },
  );
  assert.deepEqual(state.staging, []);
  assert.equal(state.logTime, null);
  const group = groupsByHour(state, today).find((candidate) => candidate.time === '18:30');
  assert.ok(group);
  assert.equal(group.entries.length, 2);
  assert.equal(group.entries.find((entry) => entry.foodId === 'arandanos')?.grams, 120);
  assert.equal(group.entries.find((entry) => entry.foodId === 'yogur-griego')?.grams, 170);

  const unstaged = run(start, { type: 'toggleStaged', foodId: 'palta' }, { type: 'toggleStaged', foodId: 'palta' });
  assert.deepEqual(unstaged.staging, []);
});

test('commit without explicit time uses now', () => {
  const state = run(createMockState(today), { type: 'toggleStaged', foodId: 'palta' }, { type: 'commitStaging', nowTime: '17:05' });
  assert.ok(groupsByHour(state, today).some((group) => group.time === '17:05'));
});

test('create food can stage it; invalid foods are rejected', () => {
  const food = { name: ' Quinoa ', baseLabel: '100 g', baseGrams: 100, unit: 'g' as const, kcal: 120, protein: 4, carbs: 21, fat: 2, fiber: 3 };
  const state = run(createMockState(today), { type: 'createFood', food, stage: true });
  const created = state.foods.at(-1);
  assert.equal(created?.name, 'Quinoa');
  assert.equal(state.staging[0].foodId, created?.id);
  const rejected = run(createMockState(today), { type: 'createFood', food: { ...food, name: '  ' }, stage: false });
  assert.equal(rejected.foods.length, createMockState(today).foods.length);
});

test('library edit, portions and delete', () => {
  const state = run(
    createMockState(today),
    { type: 'updateFood', foodId: 'palta', patch: { kcal: 170, name: 'Palta hass' } },
    { type: 'addPortion', foodId: 'palta', portion: { label: '1 palta', grams: 140 } },
    { type: 'removePortion', foodId: 'palta', label: '1/2 palta' },
  );
  const palta = state.foods.find((food) => food.id === 'palta');
  assert.equal(palta?.kcal, 170);
  assert.equal(palta?.name, 'Palta hass');
  assert.deepEqual(palta?.portions, [{ label: '1 palta', grams: 140 }]);
  const deleted = run(state, { type: 'toggleStaged', foodId: 'palta' }, { type: 'deleteFood', foodId: 'palta' });
  assert.ok(!deleted.foods.some((food) => food.id === 'palta'));
  assert.deepEqual(deleted.staging, []);
});

test('search ignores accents and case; sorts are stable', () => {
  const { foods } = createMockState(today);
  assert.deepEqual(searchFoods(foods, 'PLATANO').map((food) => food.id), ['platano']);
  assert.equal(searchFoods(foods, 'yog').length, 3);
  assert.equal(sortFoods(foods, 'alpha')[0].name, 'Almendras');
  assert.equal(sortFoods(foods, 'frequent')[0].id, 'avena');
});

test('summary averages only logged days across ranges', () => {
  const state = createMockState(today);
  for (const range of [7, 14, 30, 90] as const) {
    const summary = summarize(state, range);
    assert.equal(summary.days.length, range);
    assert.equal(summary.toId, today);
    assert.ok(summary.loggedDays <= range && summary.loggedDays > 0);
    assert.ok(summary.average.kcal > 0);
  }
  assert.equal(summarize(state, 14).loggedDays, 12);
});

test('weight stepper upserts by day and goals/appearance update', () => {
  const state = run(
    createMockState(today),
    { type: 'setWeight', dateId: today, kg: 77.45 },
    { type: 'setWeight', dateId: today, kg: 77.3 },
    { type: 'setGoals', goals: { kcal: 2000, protein: 140, carbs: 200, fat: 60, fiber: 30 } },
    { type: 'setAppearance', appearance: 'dark' },
    { type: 'setWeightTracking', enabled: false },
  );
  assert.deepEqual(state.weights.filter((entry) => entry.dateId === today), [{ dateId: today, kg: 77.3 }]);
  assert.equal(state.goals.kcal, 2000);
  assert.equal(state.appearance, 'dark');
  assert.equal(state.weightTracking, false);
});

test('appearance parsing and scheme resolution', () => {
  assert.equal(parseAppearance('dark'), 'dark');
  assert.equal(parseAppearance('bogus'), 'system');
  assert.equal(parseAppearance(null), 'system');
  assert.equal(resolveScheme('system', true), 'dark');
  assert.equal(resolveScheme('system', false), 'light');
  assert.equal(resolveScheme('light', true), 'light');
});
