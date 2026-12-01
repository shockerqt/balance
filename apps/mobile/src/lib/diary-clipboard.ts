import { chileTimeString, epochForChileDateTime } from '@/lib/dates';
import { selectionSources } from '@/components/meal/selection-sources';
import { isDateId, type MealLogDoc } from '@/services/sync/types';

export type TrayMode = 'copy' | 'move';

export type TrayEntrySummary = {
  id: string;
  name: string;
  calories: number;
  hour: string;
};

export type DiaryTray = {
  mode: TrayMode;
  sourceDate: string;
  ids: string[];
  revisions: Record<string, number>;
  entries: TrayEntrySummary[];
  explicit: boolean;
};

export type SelectionMoveInput = {
  sourceDate: string;
  ids: string[];
  revisions: Record<string, number>;
  destinationDate: string;
  /** Optional HH:mm override; omitted/null preserves each item's original Chile time. */
  time?: string | null;
};

export const QUICK_HOURS = Array.from({ length: 16 }, (_, i) => i + 7);
export const PASTE_COOLDOWN_MS = 450;

export const formatHour = (hour: number): string => `${String(hour).padStart(2, '0')}:00`;

export function clampQuarterMinutes(mins: number): number {
  const rounded = Math.round(mins / 15) * 15;
  return Math.max(0, Math.min(23 * 60 + 45, rounded));
}

export function parseMinutes(hhmm?: string | null): number {
  if (!hhmm) return 12 * 60;
  const parts = hhmm.split(':').map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return 12 * 60;
  return clampQuarterMinutes(parts[0] * 60 + parts[1]);
}

export function formatMinutes(mins: number): string {
  const bounded = clampQuarterMinutes(mins);
  return `${String(Math.floor(bounded / 60)).padStart(2, '0')}:${String(bounded % 60).padStart(2, '0')}`;
}

export function periodLabel(hour: number): string {
  if (hour < 12) return 'Mañana';
  if (hour < 18) return 'Tarde';
  return 'Noche';
}

export function traySummaryLabel(entries: readonly TrayEntrySummary[]): string {
  if (entries.length === 0) return '';
  if (entries.length === 1) return entries[0].name;
  return `${entries[0].name} +${entries.length - 1}`;
}

export function trayTotalCalories(entries: readonly TrayEntrySummary[]): number {
  return entries.reduce((sum, entry) => sum + entry.calories, 0);
}

export function trayOriginHours(entries: readonly TrayEntrySummary[]): string[] {
  return [...new Set(entries.map((entry) => entry.hour))];
}

export function trayPrimaryCtaLabel(tray: DiaryTray, currentDate: string): string {
  if (currentDate === tray.sourceDate) return 'Hora exacta';
  const hours = trayOriginHours(tray.entries);
  if (hours.length === 1) return `${tray.mode === 'move' ? 'Mover' : 'Pegar'} ${hours[0]}`;
  return tray.mode === 'move' ? 'Mover a sus horas' : 'Pegar en sus horas';
}

export function isNoOpMoveOriginHour(tray: DiaryTray | null, currentDate: string, groupHour: string): boolean {
  if (!tray || tray.mode !== 'move' || currentDate !== tray.sourceDate) return false;
  const hours = trayOriginHours(tray.entries);
  return hours.length === 1 && hours[0] === groupHour;
}

export function buildDiaryTray(
  mode: TrayMode,
  sourceDate: string,
  ids: string[],
  revisions: Record<string, number>,
  entries: TrayEntrySummary[],
  explicit: boolean,
): DiaryTray | null {
  if (!ids.length || !entries.length) return null;
  return {
    mode,
    sourceDate,
    ids: [...ids],
    revisions: { ...revisions },
    entries: [...entries],
    explicit,
  };
}

export function carrySelectionOnNavigate(
  currentDate: string,
  nextDate: string,
  ids: string[],
  revisions: Record<string, number>,
  entries: TrayEntrySummary[],
): DiaryTray | null {
  if (currentDate === nextDate) return null;
  return buildDiaryTray('copy', currentDate, ids, revisions, entries, false);
}

export function shouldRestoreSelectionOnReturn(tray: DiaryTray | null, nextDate: string): boolean {
  return Boolean(tray && !tray.explicit && nextDate === tray.sourceDate);
}

export function prepareSelectionMove(
  input: SelectionMoveInput,
  documents: MealLogDoc[],
  now = Date.now(),
): MealLogDoc[] {
  if (!isDateId(input.sourceDate) || !isDateId(input.destinationDate) || !Number.isSafeInteger(now) || now <= 0) {
    throw new Error('Elige una fecha y hora válidas.');
  }
  const override = input.time ? input.time : null;
  let fixedConsumedAt: number | null = null;
  if (override !== null) {
    fixedConsumedAt = epochForChileDateTime(input.destinationDate, override);
    if (fixedConsumedAt === null || fixedConsumedAt <= 0) {
      throw new Error('Esa fecha y hora no existen en el horario de Chile.');
    }
  } else {
    const midday = epochForChileDateTime(input.destinationDate, '12:00');
    if (midday === null || midday <= 0) {
      throw new Error('Esa fecha no existe en el horario de Chile.');
    }
  }
  const sources = selectionSources(documents, input.sourceDate, input.ids, input.revisions);
  const consumedAts = sources.map((source) => {
    if (fixedConsumedAt !== null) return fixedConsumedAt;
    const time = chileTimeString(source.consumedAt);
    const consumedAt = epochForChileDateTime(input.destinationDate, time);
    if (consumedAt === null || consumedAt <= 0) {
      throw new Error(`Las ${time} no existen el ${input.destinationDate} en el horario de Chile. Elige una hora.`);
    }
    return consumedAt;
  });
  return sources.map((source, index) => ({
    ...source,
    consumedAt: consumedAts[index],
    updatedAt: Math.max(now, source.updatedAt + 1),
  }));
}
