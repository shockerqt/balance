import { canonicalQuantityForPortion, scaleNutrition } from '@balance/domain';
import { epochForChileDateTime, timeInChile, toDateId } from '../../food-log/domain/time.ts';
import type { MealLogDoc, MealTemplateDoc, PortionSnapshot } from '../../../types/meal-log.ts';
import { isValidDailyCalorieTarget, type UserPreferencesDoc, type WeightLogDoc } from '../../../types/sync-documents.ts';
import type { DesignState, DiaryEntry, Food, Goals, NewFood, Nutrition, Portion, StagedItem } from './mock-store.ts';
import { formatAmount } from './format.ts';

const DEFAULT_GOALS: Goals = { kcal: 2200, protein: 150, carbs: 220, fat: 65, fiber: 30 };

export function initialConnectedState(appearance: DesignState['appearance']): DesignState {
  const todayId = toDateId(Date.now());
  return {
    todayId,
    dateId: todayId,
    foods: [],
    entries: [],
    selection: [],
    staging: [],
    logTime: null,
    goals: DEFAULT_GOALS,
    weights: [],
    appearance,
    weightTracking: true,
    diaryMacros: false,
    nextId: 0,
  };
}

function displayNutrition(nutrition: MealLogDoc['nutritionSnapshot']['nutritionPer100']): Nutrition {
  return {
    kcal: nutrition.calories,
    protein: nutrition.protein,
    carbs: nutrition.carbs,
    fat: nutrition.fat,
    fiber: nutrition.fiber ?? 0,
  };
}

function displayFood(document: MealTemplateDoc, uses: number, lastUsed: string | null): Food {
  const { canonicalUnit: unit, nutritionPer100, portions } = document.details;
  return {
    id: document.id,
    name: document.name,
    unit,
    baseGrams: 100,
    baseLabel: `100 ${unit}`,
    portions: portions.map((portion) => ({
      label: portion.name,
      grams: portion.canonicalQuantity / portion.portionQuantity,
      snapshot: {
        portionId: portion.id,
        name: portion.name,
        canonicalQuantity: portion.canonicalQuantity,
        portionQuantity: portion.portionQuantity,
      },
    })),
    ...displayNutrition(nutritionPer100),
    uses,
    lastUsed,
    revision: document.updatedAt,
    readOnly: document.isOfficial ? 'official' : undefined,
  };
}

export function diaryEntry(document: MealLogDoc): DiaryEntry {
  const { nutritionSnapshot, canonicalQuantity, entry } = document;
  const unit = nutritionSnapshot.canonicalUnit;
  const snapshot = entry.portionSnapshot;
  const portion: Portion | undefined = snapshot
    ? {
        label: snapshot.name,
        grams: snapshot.canonicalQuantity / snapshot.portionQuantity,
        snapshot,
      }
    : undefined;
  const portionLabel = portion
    ? entry.enteredQuantity === 1 ? portion.label : `${formatAmount(entry.enteredQuantity)} × ${portion.label}`
    : `${formatAmount(canonicalQuantity)} ${unit}`;
  return {
    id: document.id,
    dateId: toDateId(document.consumedAt),
    time: timeInChile(document.consumedAt),
    consumedAt: document.consumedAt,
    revision: document.updatedAt,
    foodId: document.templateId ?? '',
    grams: canonicalQuantity,
    portion,
    portionLabel,
    enteredQuantity: entry.enteredQuantity,
    historicalFood: {
      id: document.templateId ?? '',
      name: document.nameSnapshot,
      unit,
      baseGrams: 100,
      baseLabel: `100 ${unit}`,
      portions: [],
      ...displayNutrition(nutritionSnapshot.nutritionPer100),
      uses: 0,
      lastUsed: null,
    },
  };
}

function displayGoals(preferences: UserPreferencesDoc['preferences']): Goals {
  const goals = { ...DEFAULT_GOALS };
  if (isValidDailyCalorieTarget(preferences.dailyCalorieTarget)) goals.kcal = preferences.dailyCalorieTarget;
  const webGoals = preferences.dashboardGoals;
  if (!webGoals || typeof webGoals !== 'object') return goals;
  const record = webGoals as Record<string, unknown>;
  for (const key of ['protein', 'carbs', 'fat', 'fiber'] as const) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) goals[key] = value;
  }
  return goals;
}

export interface ConnectedDocuments {
  mealLogs: ReadonlyMap<string, MealLogDoc>;
  mealTemplates: ReadonlyMap<string, MealTemplateDoc>;
  weightLogs: ReadonlyMap<string, WeightLogDoc>;
  userPreferences: ReadonlyMap<string, UserPreferencesDoc>;
}

export function projectDocuments(documents: ConnectedDocuments) {
  const activeLogs = [...documents.mealLogs.values()].filter((document) => !document._deleted);
  const entries = activeLogs.map(diaryEntry);
  const usage = new Map<string, { count: number; time: number }>();
  for (const log of activeLogs) {
    if (!log.templateId) continue;
    const previous = usage.get(log.templateId);
    usage.set(log.templateId, { count: (previous?.count ?? 0) + 1, time: Math.max(previous?.time ?? 0, log.consumedAt) });
  }
  const foods = [...documents.mealTemplates.values()].filter((document) => !document._deleted).map((document) => {
    const stats = usage.get(document.id);
    return displayFood(document, stats?.count ?? 0, stats ? toDateId(stats.time) : null);
  });
  const weights = [...documents.weightLogs.values()].filter((document) => !document._deleted)
    .map((document) => ({ dateId: document.id, kg: document.weightGrams / 1000, revision: document.updatedAt }))
    .sort((first, second) => first.dateId.localeCompare(second.dateId));
  const preferences = preferenceDocument(documents)?.preferences ?? {};
  return {
    foods,
    entries,
    weights,
    goals: displayGoals(preferences),
    weightTracking: preferences.weightTrackingEnabled !== false,
    diaryMacros: preferences.diaryMacrosEnabled === true,
  };
}

export function preferenceDocument(documents: ConnectedDocuments): UserPreferencesDoc | undefined {
  return [...documents.userPreferences.values()].reduce<UserPreferencesDoc | undefined>((latest, document) =>
    !document._deleted && (!latest || document.updatedAt > latest.updatedAt) ? document : latest, undefined);
}

export function requireCurrentRevision(expected: number | undefined, current: number | undefined): void {
  if (expected !== undefined && current !== expected) {
    throw new Error('Los datos cambiaron en otro dispositivo. Vuelve a abrir el editor para guardar con los datos actuales.');
  }
}

export function updatedRevision(document?: { updatedAt: number }): number {
  return Math.max(Date.now(), (document?.updatedAt ?? 0) + 1);
}

export function canonicalTime(dateId: string, time: string): number {
  const value = epochForChileDateTime(dateId, time);
  if (value === null || value <= 0) throw new Error('La hora seleccionada no existe en Santiago para esa fecha.');
  return value;
}

export function reviseDiaryEntry(
  document: MealLogDoc,
  edit: { grams: number; time: string; portion?: Portion },
): MealLogDoc {
  if (!Number.isFinite(edit.grams) || edit.grams <= 0) throw new Error('Ingresa una cantidad mayor que cero.');
  const sourceTime = timeInChile(document.consumedAt);
  const portionSnapshot = edit.portion?.snapshot;
  const previousPortion = document.entry.portionSnapshot;
  const samePortion = portionSnapshot?.portionId === previousPortion?.portionId
    && portionSnapshot?.name === previousPortion?.name
    && portionSnapshot?.portionQuantity === previousPortion?.portionQuantity
    && portionSnapshot?.canonicalQuantity === previousPortion?.canonicalQuantity;
  const enteredQuantity = edit.grams === document.canonicalQuantity && samePortion
    ? document.entry.enteredQuantity
    : edit.grams / (edit.portion?.grams ?? 1);
  return {
    ...document,
    consumedAt: edit.time === sourceTime ? document.consumedAt : canonicalTime(toDateId(document.consumedAt), edit.time),
    canonicalQuantity: edit.grams,
    entry: { enteredQuantity, ...(portionSnapshot ? { portionSnapshot } : {}) },
    updatedAt: updatedRevision(document),
  };
}

export function moveDiaryEntry(document: MealLogDoc, dateId: string, time?: string): MealLogDoc {
  const originalTime = timeInChile(document.consumedAt);
  const destination = dateId === toDateId(document.consumedAt) && (!time || time === originalTime)
    ? document.consumedAt
    : canonicalTime(dateId, time ?? originalTime);
  return { ...document, consumedAt: destination, updatedAt: updatedRevision(document) };
}

export function copyDiaryEntry(document: MealLogDoc, dateId: string, time?: string): MealLogDoc {
  const copy = moveDiaryEntry(document, dateId, time);
  delete copy.provenance;
  return {
    ...copy,
    id: crypto.randomUUID(),
    updatedAt: updatedRevision(),
    copySource: { id: document.id, updatedAt: document.updatedAt },
  };
}

export function registerDiaryEntry(
  template: MealTemplateDoc,
  item: StagedItem,
  consumedAt: number,
): MealLogDoc {
  const { canonicalUnit, nutritionPer100, brand, portions } = template.details;
  const selectedPortion = item.portion?.snapshot;
  const definition = selectedPortion?.portionId
    ? portions.find((portion) => portion.id === selectedPortion.portionId)
    : undefined;
  if (selectedPortion && (
    !definition || definition.name !== selectedPortion.name || canonicalQuantityForPortion(1, definition) !== item.grams
  )) {
    throw new Error('Una porción seleccionada cambió en la biblioteca. Vuelve a elegir la cantidad.');
  }
  const portionSnapshot: PortionSnapshot | undefined = definition ? {
    portionId: definition.id,
    name: definition.name,
    portionQuantity: definition.portionQuantity,
    canonicalQuantity: definition.canonicalQuantity,
  } : undefined;
  return {
    id: crypto.randomUUID(),
    templateId: template.id,
    nameSnapshot: template.name,
    nutritionSnapshot: { schemaVersion: 2, canonicalUnit, nutritionPer100, ...(brand === undefined ? {} : { brand }) },
    canonicalQuantity: item.grams,
    entry: portionSnapshot ? { enteredQuantity: 1, portionSnapshot } : { enteredQuantity: item.grams },
    consumedAt,
    updatedAt: updatedRevision(),
    _deleted: false,
  };
}

export function reviseTemplate(food: NewFood, original?: MealTemplateDoc): MealTemplateDoc {
  const name = food.name.trim();
  if (!name || Array.from(name).length > 160) throw new Error('El nombre debe tener entre 1 y 160 caracteres.');
  if (!Number.isFinite(food.baseGrams) || food.baseGrams <= 0) throw new Error('La porción base debe ser mayor que cero.');
  const previousNutrition = original?.details.nutritionPer100;
  const editedNutrition = scaleNutrition({
    calories: food.kcal, protein: food.protein, carbs: food.carbs, fat: food.fat, fiber: food.fiber,
  }, 100 / food.baseGrams);
  if (Object.values(editedNutrition).some((value) => typeof value === 'number' && (!Number.isFinite(value) || value < 0))) {
    throw new Error('Revisa las cantidades de energía y nutrientes.');
  }
  if ((previousNutrition?.fiber ?? 0) === editedNutrition.fiber) delete editedNutrition.fiber;

  const portions = (food.portions ?? []).map((portion) => {
    if (portion.snapshot?.portionId) {
      const { portionId: id, name, canonicalQuantity, portionQuantity } = portion.snapshot;
      return { id, name, canonicalQuantity, portionQuantity };
    }
    if (!portion.label.trim() || Array.from(portion.label).length > 120 || !Number.isFinite(portion.grams) || portion.grams <= 0) {
      throw new Error('Revisa el nombre y la cantidad de la porción guardada.');
    }
    return { id: crypto.randomUUID(), name: portion.label.trim(), canonicalQuantity: portion.grams, portionQuantity: 1 };
  });
  if (!original && food.baseGrams !== 100 && portions.length === 0) {
    portions.push({ id: crypto.randomUUID(), name: food.baseLabel, canonicalQuantity: food.baseGrams, portionQuantity: 1 });
  }

  return {
    ...original,
    id: original?.id ?? crypto.randomUUID(),
    name,
    isOfficial: false,
    details: {
      ...original?.details,
      schemaVersion: 2,
      canonicalUnit: food.unit,
      nutritionPer100: { ...previousNutrition, ...editedNutrition },
      portions,
    },
    updatedAt: updatedRevision(original),
    _deleted: false,
  };
}
