/** Deterministic mock data reproducing the docs/design/reference/web artboards. */
import { addDays } from './dates.ts';
import type { Appearance, DesignState, DiaryEntry, Food, WeightEntry } from './mock-store.ts';

type FoodSeed = [id: string, name: string, baseLabel: string, baseGrams: number, unit: 'g' | 'ml',
  kcal: number, protein: number, carbs: number, fat: number, fiber: number, uses: number, portions: [string, number][]];

const FOOD_SEEDS: FoodSeed[] = [
  ['yogur-griego', 'Yogur griego natural', '100 g', 100, 'g', 86, 10, 3.6, 4, 0, 23, [['1 pote', 170], ['1 cda', 15]]],
  ['avena', 'Avena en hojuelas', '100 g', 100, 'g', 379, 13, 68, 6.5, 10, 31, [['1 taza', 80]]],
  ['pollo', 'Pechuga de pollo a la plancha', '100 g', 100, 'g', 165, 31, 0, 3.6, 0, 19, [['1 filete', 150]]],
  ['arroz', 'Arroz blanco cocido', '100 g', 100, 'g', 130, 2.7, 28, 0.3, 0.4, 17, [['1 taza', 180]]],
  ['platano', 'Plátano', '1 unidad · 118 g', 118, 'g', 105, 1.3, 27, 0.4, 3.1, 14, [['1 unidad', 118]]],
  ['almendras', 'Almendras', '100 g', 100, 'g', 579, 21, 22, 50, 12.5, 12, [['1 puñado', 30]]],
  ['huevo', 'Huevo', '1 unidad · 50 g', 50, 'g', 78, 6.3, 0.6, 5.3, 0, 26, [['2 unidades', 100]]],
  ['pan-integral', 'Pan integral', '1 rebanada · 40 g', 40, 'g', 80, 4, 14, 1, 2.8, 22, [['2 rebanadas', 80]]],
  ['palta', 'Palta', '100 g', 100, 'g', 160, 2, 8.5, 14.7, 6.7, 9, [['1/2 palta', 70]]],
  ['leche', 'Leche semidescremada', '100 ml', 100, 'ml', 46, 3.2, 4.8, 1.5, 0, 16, [['1 vaso', 200]]],
  ['ensalada', 'Ensalada de lechuga y tomate', '1 plato · 200 g', 200, 'g', 60, 2, 8, 3, 3, 8, [['1 plato', 200]]],
  ['yogur-descremado', 'Yogur natural descremado', '125 g', 125, 'g', 52, 5, 7, 0.2, 0, 4, []],
  ['yogur-frutilla', 'Yogur con frutilla', '120 g', 120, 'g', 98, 4, 16, 2, 0, 3, []],
  ['arandanos', 'Arándanos', '100 g', 100, 'g', 57, 0.7, 14, 0.3, 2.4, 11, [['1 taza', 80]]],
];

/** Daily meal templates: [time, foodId, grams, portionLabel]. */
type Meal = [string, string, number, string];
const DAY_TEMPLATE: Meal[] = [
  ['08:10', 'avena', 60, '60 g'],
  ['08:10', 'platano', 118, '1 unidad · 118 g'],
  ['08:10', 'leche', 200, '1 vaso'],
  ['13:30', 'pollo', 150, '150 g'],
  ['13:30', 'arroz', 180, '180 g'],
  ['13:30', 'ensalada', 200, '1 plato'],
  ['13:30', 'palta', 70, '1/2 palta'],
  ['17:00', 'yogur-griego', 170, '170 g'],
  ['17:00', 'almendras', 30, '30 g'],
  ['20:45', 'pan-integral', 80, '2 rebanadas'],
  ['20:45', 'huevo', 100, '2 unidades'],
];

/** Days offset from today (negative) left empty, matching the Resumen artboard gaps. */
const EMPTY_OFFSETS = new Set([-10, -4, -18, -25, -40, -41, -63]);

const WEIGHT_SERIES = [78.4, 78.2, 78.3, 78.0, 78.1, 77.9, 77.7, 77.8, 77.5, 77.4, 77.5, 77.2, 77.1, 77.0];

export function createMockState(todayId: string, appearance: Appearance = 'system'): DesignState {
  const foods: Food[] = FOOD_SEEDS.map(
    ([id, name, baseLabel, baseGrams, unit, kcal, protein, carbs, fat, fiber, uses, portions]) => ({
      id, name, baseLabel, baseGrams, unit, kcal, protein, carbs, fat, fiber, uses,
      lastUsed: uses > 10 ? todayId : addDays(todayId, -uses),
      portions: portions.map(([label, grams]) => ({ label, grams })),
    }),
  );

  const entries: DiaryEntry[] = [];
  let nextId = 1;
  for (let offset = -89; offset <= 0; offset += 1) {
    if (EMPTY_OFFSETS.has(offset)) continue;
    const dateId = addDays(todayId, offset);
    // Vary the day slightly so the calorie chart is not flat; today stops at 17:00.
    const skip = offset === 0 ? 2 : Math.abs(offset) % 5;
    DAY_TEMPLATE.forEach(([time, foodId, grams, portionLabel], index) => {
      if (offset === 0 && time > '17:00') return;
      if (offset !== 0 && index === skip + 3 && skip > 2) return;
      const scale = offset === 0 ? 1 : 1 + ((Math.abs(offset * 7 + index) % 5) - 2) * 0.08;
      entries.push({
        id: `e${nextId++}`, dateId, time, foodId,
        grams: Math.round(grams * scale), portionLabel: scale === 1 ? portionLabel : `${Math.round(grams * scale)} g`,
        portion: scale === 1 ? foods.find((food) => food.id === foodId)?.portions.find((candidate) =>
          candidate.grams === grams && (portionLabel === candidate.label || portionLabel.startsWith(`${candidate.label} · `)),
        ) : undefined,
      });
    });
  }

  const weights: WeightEntry[] = WEIGHT_SERIES.map((kg, index) => ({
    dateId: addDays(todayId, index - (WEIGHT_SERIES.length - 1) - 1),
    kg,
  }));

  return {
    todayId,
    dateId: todayId,
    foods,
    entries,
    selection: [],
    staging: [],
    logTime: null,
    goals: { kcal: 2200, protein: 150, carbs: 240, fat: 70, fiber: 30 },
    weights,
    appearance,
    weightTracking: true,
    nextId,
  };
}
