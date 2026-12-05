import type { MealLogDoc, MealTemplateDoc } from './meal-log.ts';

/** The server persists the whole open preference object on each update. */
export type UserPreferences = Record<string, unknown>;

export interface UserPreferencesDoc {
  id: string | number;
  preferences: UserPreferences;
  updatedAt: number;
  _deleted: boolean;
}

export interface WeightLogDoc {
  id: string;
  weightGrams: number;
  updatedAt: number;
  _deleted: boolean;
}

export interface SyncDocuments {
  mealLogs: MealLogDoc;
  mealTemplates: MealTemplateDoc;
  weightLogs: WeightLogDoc;
  userPreferences: UserPreferencesDoc;
}

export type SyncCollection = keyof SyncDocuments;
export type SyncDocument = SyncDocuments[SyncCollection];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRevision(value: Record<string, unknown>): boolean {
  return typeof value.updatedAt === 'number' && Number.isSafeInteger(value.updatedAt) &&
    value.updatedAt > 0 && typeof value._deleted === 'boolean';
}

export function isValidDailyCalorieTarget(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 500 && value <= 10_000;
}

export function isUserPreferencesDoc(value: unknown): value is UserPreferencesDoc {
  if (!isObject(value) || !isObject(value.preferences)) return false;
  const { id, preferences } = value;
  return (
    ((typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
      (typeof id === 'string' && id.length > 0)) &&
    (preferences.weightTrackingEnabled === undefined || typeof preferences.weightTrackingEnabled === 'boolean') &&
    isRevision(value)
  );
}

export function isValidWeightGrams(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1_000 &&
    value <= 500_000 && value % 100 === 0;
}

export function isWeightLogDoc(value: unknown): value is WeightLogDoc {
  if (!isObject(value) || typeof value.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.id)) return false;
  const date = new Date(`${value.id}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.id &&
    isValidWeightGrams(value.weightGrams) && isRevision(value);
}
