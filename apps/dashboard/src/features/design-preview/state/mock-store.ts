/**
 * In-memory store for the BAL-111 design preview. Pure reducer and selectors
 * only; nothing here talks to auth, services or sync (wired in BAL-112).
 */
import type { PortionSnapshot } from '../../../types/meal-log.ts';
import { addDays } from './dates.ts';

export type Appearance = 'system' | 'light' | 'dark';
export type View = 'diary' | 'library' | 'summary' | 'settings';
export type LibrarySort = 'frequent' | 'alpha' | 'recent';
export type SummaryRange = 7 | 14 | 30 | 90;

export interface Portion {
  label: string;
  grams: number;
  snapshot?: PortionSnapshot;
}

/** Nutrition values are per `baseGrams` of the food. */
export interface Food {
  id: string;
  name: string;
  baseLabel: string;
  baseGrams: number;
  unit: 'g' | 'ml';
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  portions: Portion[];
  uses: number;
  lastUsed: string | null;
  readOnly?: 'official' | 'unconfirmed';
  revision?: number;
}

export interface DiaryEntry {
  id: string;
  dateId: string;
  time: string;
  foodId: string;
  grams: number;
  portionLabel: string;
  portion?: Portion;
  enteredQuantity?: number;
  consumedAt?: number;
  revision?: number;
  historicalFood?: Food;
}

export interface StagedItem {
  foodId: string;
  grams: number;
  portionLabel: string;
  portion?: Portion;
}

export interface Goals {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
}

export interface WeightEntry {
  dateId: string;
  kg: number;
  revision?: number;
}

export interface DesignState {
  todayId: string;
  dateId: string;
  foods: Food[];
  entries: DiaryEntry[];
  selection: string[];
  staging: StagedItem[];
  logTime: string | null;
  goals: Goals;
  weights: WeightEntry[];
  appearance: Appearance;
  weightTracking: boolean;
  diaryMacros?: boolean;
  nextId: number;
}

export interface NewFood {
  name: string;
  baseLabel: string;
  baseGrams: number;
  unit: 'g' | 'ml';
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  portions?: Portion[];
}

export type DesignAction =
  | { type: 'shiftDate'; days: number }
  | { type: 'selectDate'; dateId: string }
  | { type: 'toggleEntry'; entryId: string }
  | { type: 'clearSelection' }
  | { type: 'toggleGroup'; dateId: string; entryIds: string[] }
  | { type: 'editEntry'; entryId: string; grams: number; time: string; portionLabel: string; portion?: Portion; expectedRevision?: number }
  | { type: 'copySelected'; toDateId: string; time?: string }
  | { type: 'moveSelected'; toDateId: string; time?: string }
  | { type: 'deleteSelected' }
  | { type: 'toggleStaged'; foodId: string }
  | { type: 'adjustStaged'; foodId: string; grams: number; portionLabel: string; portion?: Portion }
  | { type: 'setLogTime'; time: string | null }
  | { type: 'commitStaging'; nowTime: string }
  | { type: 'createFood'; food: NewFood; stage: boolean }
  | { type: 'updateFood'; foodId: string; patch: Partial<NewFood>; expectedRevision?: number }
  | { type: 'deleteFood'; foodId: string; expectedRevision?: number }
  | { type: 'addPortion'; foodId: string; portion: Portion; expectedRevision?: number }
  | { type: 'removePortion'; foodId: string; label: string; expectedRevision?: number }
  | { type: 'setGoals'; goals: Goals }
  | { type: 'setAppearance'; appearance: Appearance }
  | { type: 'setWeightTracking'; enabled: boolean }
  | { type: 'setDiaryMacros'; enabled: boolean }
  | { type: 'setWeight'; dateId: string; kg: number; expectedRevision?: number };

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function sortEntries(entries: DiaryEntry[]): DiaryEntry[] {
  return [...entries].sort((a, b) => a.consumedAt !== undefined && b.consumedAt !== undefined
    ? a.consumedAt - b.consumedAt
    : a.dateId.localeCompare(b.dateId) || a.time.localeCompare(b.time));
}

export function defaultPortionLabel(food: Food, grams: number): string {
  const portion = food.portions.find((candidate) => candidate.grams === grams);
  if (portion) return portion.label;
  return `${round1(grams)} ${food.unit}`;
}

export function designReducer(state: DesignState, action: DesignAction): DesignState {
  switch (action.type) {
    case 'shiftDate':
      return { ...state, dateId: addDays(state.dateId, action.days) };
    case 'selectDate':
      return { ...state, dateId: action.dateId };
    case 'toggleEntry': {
      const entry = state.entries.find((item) => item.id === action.entryId && item.dateId === state.dateId);
      if (!entry) return state;
      return designReducer(state, { type: 'toggleGroup', dateId: entry.dateId, entryIds: [entry.id] });
    }
    case 'toggleGroup': {
      const selected = state.entries.filter((entry) => entry.dateId === action.dateId && state.selection.includes(entry.id));
      const ids = new Set(selected.map((entry) => entry.id));
      const remove = action.entryIds.every((id) => ids.has(id));
      for (const id of action.entryIds) {
        if (remove) ids.delete(id);
        else ids.add(id);
      }
      return { ...state, selection: [...ids] };
    }
    case 'editEntry': {
      if (!Number.isFinite(action.grams) || action.grams <= 0 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(action.time)) return state;
      const { entryId, grams, portion, portionLabel, time } = action;
      return {
        ...state,
        entries: sortEntries(state.entries.map((entry) =>
          entry.id === entryId ? { ...entry, grams, portion, portionLabel, time } : entry,
        )),
      };
    }
    case 'clearSelection':
      return { ...state, selection: [] };
    case 'copySelected': {
      let nextId = state.nextId;
      const copies = state.entries
        .filter((entry) => state.selection.includes(entry.id))
        .map((entry) => ({ ...entry, id: `e${nextId++}`, dateId: action.toDateId, time: action.time ?? entry.time }));
      return { ...state, entries: sortEntries([...state.entries, ...copies]), selection: [], nextId };
    }
    case 'moveSelected':
      return {
        ...state,
        entries: sortEntries(
          state.entries.map((entry) =>
            state.selection.includes(entry.id) ? { ...entry, dateId: action.toDateId, time: action.time ?? entry.time } : entry,
          ),
        ),
        selection: [],
      };
    case 'deleteSelected':
      return {
        ...state,
        entries: state.entries.filter((entry) => !state.selection.includes(entry.id)),
        selection: [],
      };
    case 'toggleStaged': {
      if (state.staging.some((item) => item.foodId === action.foodId)) {
        return { ...state, staging: state.staging.filter((item) => item.foodId !== action.foodId) };
      }
      const food = state.foods.find((candidate) => candidate.id === action.foodId);
      if (!food) return state;
      const portion = food.portions[0];
      return {
        ...state,
        staging: [...state.staging, { foodId: food.id, grams: portion?.grams ?? food.baseGrams, portionLabel: portion?.label ?? food.baseLabel, ...(portion ? { portion } : {}) }],
      };
    }
    case 'adjustStaged':
      if (!(action.grams > 0)) return state;
      return {
        ...state,
        staging: state.staging.map((item) =>
          item.foodId === action.foodId ? { ...item, grams: action.grams, portionLabel: action.portionLabel, portion: action.portion } : item,
        ),
      };
    case 'setLogTime':
      return { ...state, logTime: action.time };
    case 'commitStaging': {
      if (state.staging.length === 0) return state;
      const time = state.logTime ?? action.nowTime;
      let nextId = state.nextId;
      const added = state.staging.map((item) => ({
        id: `e${nextId++}`,
        dateId: state.dateId,
        time,
        foodId: item.foodId,
        grams: item.grams,
        portionLabel: item.portionLabel,
        portion: foodById(state, item.foodId)?.portions.find((portion) =>
          portion.label === item.portionLabel && portion.grams === item.grams,
        ),
      }));
      const stagedIds = new Set(state.staging.map((item) => item.foodId));
      return {
        ...state,
        entries: sortEntries([...state.entries, ...added]),
        foods: state.foods.map((food) =>
          stagedIds.has(food.id) ? { ...food, uses: food.uses + 1, lastUsed: state.dateId } : food,
        ),
        staging: [],
        logTime: null,
        nextId,
      };
    }
    case 'createFood': {
      const name = action.food.name.trim();
      if (!name || !(action.food.baseGrams > 0)) return state;
      const food: Food = { ...action.food, name, id: `f${state.nextId}`, portions: action.food.portions ?? [], uses: 0, lastUsed: null };
      const next = { ...state, foods: [...state.foods, food], nextId: state.nextId + 1 };
      return action.stage
        ? { ...next, staging: [...next.staging, { foodId: food.id, grams: food.baseGrams, portionLabel: food.baseLabel }] }
        : next;
    }
    case 'updateFood':
      return {
        ...state,
        foods: state.foods.map((food) =>
          food.id === action.foodId
            ? { ...food, ...action.patch, name: (action.patch.name ?? food.name).trim() || food.name }
            : food,
        ),
      };
    case 'deleteFood':
      return {
        ...state,
        foods: state.foods.filter((food) => food.id !== action.foodId),
        staging: state.staging.filter((item) => item.foodId !== action.foodId),
      };
    case 'addPortion': {
      const label = action.portion.label.trim();
      if (!label || !(action.portion.grams > 0)) return state;
      return {
        ...state,
        foods: state.foods.map((food) =>
          food.id === action.foodId && !food.portions.some((portion) => portion.label === label)
            ? { ...food, portions: [...food.portions, { label, grams: action.portion.grams }] }
            : food,
        ),
      };
    }
    case 'removePortion':
      return {
        ...state,
        foods: state.foods.map((food) =>
          food.id === action.foodId
            ? { ...food, portions: food.portions.filter((portion) => portion.label !== action.label) }
            : food,
        ),
      };
    case 'setGoals':
      return { ...state, goals: { ...action.goals } };
    case 'setAppearance':
      return { ...state, appearance: action.appearance };
    case 'setDiaryMacros':
      return { ...state, diaryMacros: action.enabled };
    case 'setWeightTracking':
      return { ...state, weightTracking: action.enabled };
    case 'setWeight': {
      if (!(action.kg > 0)) return state;
      const kg = round1(action.kg);
      const others = state.weights.filter((entry) => entry.dateId !== action.dateId);
      return {
        ...state,
        weights: [...others, { dateId: action.dateId, kg }].sort((a, b) => a.dateId.localeCompare(b.dateId)),
      };
    }
  }
}

/* ---------- selectors ---------- */

export interface Nutrition {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
}

const ZERO: Nutrition = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };

export function nutritionFor(food: Food, grams: number): Nutrition {
  const factor = grams / food.baseGrams;
  return {
    kcal: food.kcal * factor,
    protein: food.protein * factor,
    carbs: food.carbs * factor,
    fat: food.fat * factor,
    fiber: food.fiber * factor,
  };
}

function addNutrition(a: Nutrition, b: Nutrition): Nutrition {
  return {
    kcal: a.kcal + b.kcal,
    protein: a.protein + b.protein,
    carbs: a.carbs + b.carbs,
    fat: a.fat + b.fat,
    fiber: a.fiber + b.fiber,
  };
}

export function foodById(state: DesignState, foodId: string): Food | undefined {
  return state.foods.find((food) => food.id === foodId);
}

export function entryNutrition(state: DesignState, entry: DiaryEntry): Nutrition {
  const food = entry.historicalFood ?? foodById(state, entry.foodId);
  return food ? nutritionFor(food, entry.grams) : ZERO;
}

export function dayTotals(state: DesignState, dateId: string): Nutrition {
  return state.entries
    .filter((entry) => entry.dateId === dateId)
    .reduce((total, entry) => addNutrition(total, entryNutrition(state, entry)), ZERO);
}

export interface HourGroup {
  id: string;
  time: string;
  totals: Nutrition;
  entries: DiaryEntry[];
}

export function groupsByHour(state: DesignState, dateId: string): HourGroup[] {
  const groups: HourGroup[] = [];
  for (const entry of sortEntries(state.entries.filter((candidate) => candidate.dateId === dateId))) {
    const id = entry.consumedAt === undefined ? entry.time : String(Math.floor(entry.consumedAt / 60_000));
    let group = groups.at(-1);
    if (group?.id !== id) {
      group = { id, time: entry.time, totals: ZERO, entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
    group.totals = addNutrition(group.totals, entryNutrition(state, entry));
  }
  return groups;
}

export function datesWithEntries(state: DesignState): Set<string> {
  return new Set(state.entries.map((entry) => entry.dateId));
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

export function searchFoods(foods: Food[], query: string): Food[] {
  const needle = normalize(query.trim());
  if (!needle) return foods;
  return foods.filter((food) => normalize(food.name).includes(needle));
}

export function sortFoods(foods: Food[], sort: LibrarySort): Food[] {
  const copy = [...foods];
  if (sort === 'alpha') return copy.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  if (sort === 'recent') {
    return copy.sort((a, b) => (b.lastUsed ?? '').localeCompare(a.lastUsed ?? '') || b.uses - a.uses);
  }
  return copy.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name, 'es'));
}

export interface SummaryDay {
  dateId: string;
  kcal: number;
}

export interface Summary {
  fromId: string;
  toId: string;
  days: SummaryDay[];
  loggedDays: number;
  average: Nutrition;
  weights: WeightEntry[];
}

export function summarize(state: DesignState, range: SummaryRange): Summary {
  const fromId = addDays(state.todayId, -(range - 1));
  const days: SummaryDay[] = [];
  let total = ZERO;
  let loggedDays = 0;
  const loggedDates = datesWithEntries(state);
  for (let index = 0; index < range; index += 1) {
    const dateId = addDays(fromId, index);
    const totals = dayTotals(state, dateId);
    days.push({ dateId, kcal: totals.kcal });
    if (loggedDates.has(dateId)) {
      loggedDays += 1;
      total = addNutrition(total, totals);
    }
  }
  const divisor = Math.max(loggedDays, 1);
  return {
    fromId,
    toId: state.todayId,
    days,
    loggedDays,
    average: {
      kcal: total.kcal / divisor,
      protein: total.protein / divisor,
      carbs: total.carbs / divisor,
      fat: total.fat / divisor,
      fiber: total.fiber / divisor,
    },
    weights: state.weights.filter((entry) => entry.dateId >= fromId && entry.dateId <= state.todayId),
  };
}

export function latestWeightBefore(state: DesignState, dateId: string): WeightEntry | undefined {
  return [...state.weights].reverse().find((entry) => entry.dateId < dateId);
}

export function weightOn(state: DesignState, dateId: string): WeightEntry | undefined {
  return state.weights.find((entry) => entry.dateId === dateId);
}

/* ---------- appearance persistence (local only) ---------- */

export const APPEARANCE_STORAGE_KEY = 'balance.design.appearance';

export function parseAppearance(saved: string | null): Appearance {
  return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
}

export function resolveScheme(appearance: Appearance, prefersDark: boolean): 'light' | 'dark' {
  if (appearance === 'system') return prefersDark ? 'dark' : 'light';
  return appearance;
}
