import { useEffect, useMemo, useRef, useState } from 'react';
import { RemoteFoodLogRepository, type RemotePersistenceState } from '../../food-log/services/remote-food-log-repository.ts';
import { toDateId } from '../../food-log/domain/time.ts';
import type { MealLogDoc, MealTemplateDoc } from '../../../types/meal-log.ts';
import { isValidDailyCalorieTarget, isValidWeightGrams, type SyncCollection, type UserPreferencesDoc, type WeightLogDoc } from '../../../types/sync-documents.ts';
import {
  canonicalTime,
  copyDiaryEntry,
  initialConnectedState,
  moveDiaryEntry,
  preferenceDocument,
  projectDocuments,
  registerDiaryEntry,
  requireCurrentRevision,
  reviseDiaryEntry,
  reviseTemplate,
  updatedRevision,
  type ConnectedDocuments,
} from '../state/connected-design-domain.ts';
import { designReducer, type StagedItem } from '../state/mock-store.ts';
import { readAppearance, useDesignScheme } from './use-design-store.ts';
import type { DesignDispatch } from '../types.ts';

const INITIAL_SYNC: RemotePersistenceState = { phase: 'connecting', ready: false, pending: 0, error: null };
const EMPTY_DOCUMENTS: ConnectedDocuments = {
  mealLogs: new Map(),
  mealTemplates: new Map(),
  weightLogs: new Map(),
  userPreferences: new Map(),
};
const UNSAVED_WARNING = 'Aún hay cambios sin confirmar. Si sales ahora, se pueden perder.';

function mergeCollection<T extends { id: string | number; updatedAt: number }>(
  current: ReadonlyMap<string, T>,
  documents: T[],
  mode: 'replace' | 'merge',
): ReadonlyMap<string, T> {
  const next = mode === 'replace' ? new Map<string, T>() : new Map(current);
  for (const document of documents) {
    const id = String(document.id);
    if ((next.get(id)?.updatedAt ?? -1) <= document.updatedAt) next.set(id, document);
  }
  return next;
}

export function useConnectedDesignStore(accessToken: string, userId: string) {
  const [documents, setDocuments] = useState(EMPTY_DOCUMENTS);
  const [local, setLocal] = useState(() => initialConnectedState(readAppearance()));
  const [sync, setSync] = useState(INITIAL_SYNC);
  const [notice, setNotice] = useState<string | null>(null);
  const repo = useRef<RemoteFoodLogRepository | null>(null);
  const registering = useRef(new Map<string, StagedItem>());
  const creating = useRef(new Map<string, StagedItem | null>());
  const createdInSession = useRef(new Set<string>());
  const acceptedCallbacks = useRef(new Map<string, { revision: number; run: () => void }>());

  const projection = useMemo(() => projectDocuments(documents), [documents]);
  const state = useMemo(() => {
    const entryIds = new Set(projection.entries.map((entry) => entry.id));
    const foods = projection.foods.map((food) => ({
      ...food,
      readOnly: food.readOnly ?? (
        !Object.hasOwn(documents.mealTemplates.get(food.id) ?? {}, 'provenance')
        && !createdInSession.current.has(food.id) && !creating.current.has(food.id) ? 'unconfirmed' as const : undefined
      ),
    }));
    return { ...local, ...projection, foods, selection: local.selection.filter((id) => entryIds.has(id)) };
  }, [local, projection, documents.mealTemplates]);

  const scheme = useDesignScheme(state.appearance);

  useEffect(() => {
    let active = true;
    const applyMealLogs = (items: MealLogDoc[], mode: 'replace' | 'merge') => {
      if (active) setDocuments((previous) => ({ ...previous, mealLogs: mergeCollection(previous.mealLogs, items, mode) }));
    };
    const applyTemplates = (items: MealTemplateDoc[], mode: 'replace' | 'merge') => {
      if (active) setDocuments((previous) => ({ ...previous, mealTemplates: mergeCollection(previous.mealTemplates, items, mode) }));
    };
    const applyWeights = (items: WeightLogDoc[], mode: 'replace' | 'merge') => {
      if (active) setDocuments((previous) => ({ ...previous, weightLogs: mergeCollection(previous.weightLogs, items, mode) }));
    };
    const applyPreferences = (items: UserPreferencesDoc[], mode: 'replace' | 'merge') => {
      if (active) setDocuments((previous) => ({ ...previous, userPreferences: mergeCollection(previous.userPreferences, items, mode) }));
    };
    const repository = new RemoteFoodLogRepository({
      reconcileFromStart: true,
      onMealLogs: applyMealLogs,
      onMealTemplates: applyTemplates,
      onWeightLogs: applyWeights,
      onUserPreferences: applyPreferences,
      onState: (next) => { if (active) setSync(next); },
      onWriteSettled: (result) => {
        if (!active) return;
        if (result.status !== 'accepted') {
          setNotice(result.status === 'conflict'
            ? 'El registro cambió en otro dispositivo. Revisa los datos sincronizados antes de volver a guardar.'
            : 'Balance rechazó un cambio. Revisa los datos e inténtalo de nuevo.');
        }
        if (result.collection === 'mealLogs') {
          const staging = registering.current.get(result.id);
          registering.current.delete(result.id);
          if (staging && result.status === 'accepted') {
            setLocal((previous) => {
              const remaining = previous.staging.filter((item) => item !== staging);
              return { ...previous, staging: remaining, logTime: remaining.length ? previous.logTime : null };
            });
          }
        }
        const key = `${result.collection}:${result.id}`;
        const callback = acceptedCallbacks.current.get(key);
        if (callback?.revision === result.updatedAt) {
          acceptedCallbacks.current.delete(key);
          if (result.status === 'accepted') callback.run();
        }
        if (result.collection === 'mealTemplates' && creating.current.has(result.id)) {
          const staged = creating.current.get(result.id);
          creating.current.delete(result.id);
          if (result.status === 'accepted') {
            createdInSession.current.add(result.id);
            if (staged) setLocal((previous) => ({ ...previous, staging: [...previous.staging, staged] }));
          }
        }
      },
    });
    repo.current = repository;
    return () => {
      active = false;
      repo.current = null;
      repository.disconnect();
    };
  }, [userId]);

  useEffect(() => {
    repo.current?.connect(accessToken, userId);
  }, [accessToken, userId]);

  useEffect(() => {
    const refreshDate = () => {
      const todayId = toDateId(Date.now());
      setLocal((previous) => previous.todayId === todayId ? previous : {
        ...previous,
        todayId,
        dateId: previous.dateId === previous.todayId ? todayId : previous.dateId,
      });
    };
    const timer = window.setInterval(refreshDate, 30_000);
    window.addEventListener('focus', refreshDate);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshDate);
    };
  }, []);

  useEffect(() => {
    if (sync.pending === 0) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sync.pending]);

  const dispatch: DesignDispatch = (action, onAccepted) => {
    switch (action.type) {
      case 'shiftDate':
      case 'selectDate':
      case 'toggleEntry':
      case 'toggleGroup':
      case 'clearSelection':
      case 'toggleStaged':
      case 'adjustStaged':
      case 'setLogTime':
      case 'setAppearance': {
        const next = designReducer(state, action);
        setLocal((previous) => ({
          ...previous,
          dateId: next.dateId,
          selection: next.selection,
          staging: next.staging,
          logTime: next.logTime,
          appearance: next.appearance,
        }));
        return true;
      }
    }

    const repository = repo.current;
    if (!repository?.getState().ready || repository.getState().pending > 0) return false;
    setNotice(null);
    const followWrite = (collection: SyncCollection, document: { id: string | number; updatedAt: number }) => {
      if (onAccepted) acceptedCallbacks.current.set(`${collection}:${document.id}`, { revision: document.updatedAt, run: onAccepted });
    };
    try {
      switch (action.type) {
        case 'editEntry': {
          const document = documents.mealLogs.get(action.entryId);
          if (!document || document._deleted) throw new Error('El registro ya no está disponible.');
          requireCurrentRevision(action.expectedRevision, document.updatedAt);
          const update = reviseDiaryEntry(document, action);
          followWrite('mealLogs', update);
          repository.pushMealLogs([update]);
          break;
        }
        case 'copySelected':
        case 'moveSelected':
        case 'deleteSelected': {
          const selected = state.selection.map((id) => documents.mealLogs.get(id))
            .filter((document): document is MealLogDoc => document !== undefined && !document._deleted);
          const updates = selected.map((document) => {
            if (action.type === 'deleteSelected') return { ...document, updatedAt: updatedRevision(document), _deleted: true };
            const carry = action.type === 'copySelected' ? copyDiaryEntry : moveDiaryEntry;
            return carry(document, action.toDateId, action.time);
          });
          if (!updates.length) return false;
          repository.pushMealLogs(updates);
          setLocal((previous) => ({ ...previous, selection: [] }));
          break;
        }
        case 'commitStaging': {
          const consumedAt = canonicalTime(state.dateId, state.logTime ?? action.nowTime);
          const updates = state.staging.map((item) => {
            const template = documents.mealTemplates.get(item.foodId);
            if (!template || template._deleted) throw new Error('Un alimento seleccionado ya no está disponible. Quítalo para continuar.');
            return registerDiaryEntry(template, item, consumedAt);
          });
          if (!updates.length) return false;
          for (const [index, update] of updates.entries()) registering.current.set(update.id, state.staging[index]);
          repository.pushMealLogs(updates);
          break;
        }
        case 'createFood': {
          const document = reviseTemplate(action.food);
          const basePortion = document.details.portions.find((portion) => portion.name === action.food.baseLabel);
          creating.current.set(document.id, action.stage ? {
            foodId: document.id, grams: action.food.baseGrams, portionLabel: action.food.baseLabel,
            ...(basePortion ? { portion: {
              label: basePortion.name,
              grams: basePortion.canonicalQuantity / basePortion.portionQuantity,
              snapshot: {
                portionId: basePortion.id,
                name: basePortion.name,
                canonicalQuantity: basePortion.canonicalQuantity,
                portionQuantity: basePortion.portionQuantity,
              },
            } } : {}),
          } : null);
          followWrite('mealTemplates', document);
          repository.pushMealTemplates([document]);
          break;
        }
        case 'updateFood':
        case 'deleteFood':
        case 'addPortion':
        case 'removePortion': {
          const document = documents.mealTemplates.get(action.foodId);
          const food = state.foods.find((candidate) => candidate.id === action.foodId);
          if (!document || !food || food.readOnly) throw new Error('Este alimento está disponible en modo de lectura.');
          requireCurrentRevision(action.expectedRevision, document.updatedAt);
          const next = designReducer(state, action).foods.find((candidate) => candidate.id === action.foodId);
          const update = next
            ? reviseTemplate(next, document)
            : { ...document, updatedAt: updatedRevision(document), _deleted: true };
          followWrite('mealTemplates', update);
          repository.pushMealTemplates([update]);
          if (!next) setLocal((previous) => ({ ...previous, staging: previous.staging.filter((item) => item.foodId !== food.id) }));
          break;
        }
        case 'setGoals':
        case 'setWeightTracking':
        case 'setDiaryMacros': {
          const document = preferenceDocument(documents);
          if (repository.isCollectionPartial('userPreferences') && !document) {
            throw new Error('Aún no podemos confirmar los ajustes de la cuenta. Inténtalo cuando termine la sincronización.');
          }
          const preferences = { ...document?.preferences };
          if (action.type === 'setGoals') {
            const { kcal, ...dashboardGoals } = action.goals;
            if (!isValidDailyCalorieTarget(kcal)) throw new Error('La meta debe estar entre 500 y 10.000 kcal.');
            if (Object.values(dashboardGoals).some((value) => !Number.isFinite(value) || value < 0)) {
              throw new Error('Revisa las metas de macronutrientes.');
            }
            preferences.dailyCalorieTarget = kcal;
            preferences.dashboardGoals = dashboardGoals;
          } else if (action.type === 'setWeightTracking') {
            preferences.weightTrackingEnabled = action.enabled;
          } else {
            preferences.diaryMacrosEnabled = action.enabled;
          }
          const update = { id: document?.id ?? userId, preferences, updatedAt: updatedRevision(document), _deleted: false };
          followWrite('userPreferences', update);
          repository.pushUserPreferences([update]);
          break;
        }
        case 'setWeight': {
          const weightGrams = Math.round(action.kg * 1000);
          if (!isValidWeightGrams(weightGrams)) {
            throw new Error('Ingresa un peso entre 1 y 500 kg.');
          }
          const document = documents.weightLogs.get(action.dateId);
          requireCurrentRevision(action.expectedRevision, document?._deleted ? 0 : document?.updatedAt ?? 0);
          const update = { id: action.dateId, weightGrams, updatedAt: updatedRevision(document), _deleted: false };
          followWrite('weightLogs', update);
          repository.pushWeightLogs([update]);
          break;
        }
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo preparar el cambio.');
      return false;
    }
    return true;
  };

  const confirmLeave = () => !repo.current?.getState().pending || window.confirm(UNSAVED_WARNING);

  return { state, dispatch, scheme, sync, notice, confirmLeave };
}
