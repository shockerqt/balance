import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ViewProps } from '../../types.ts';
import { localTime } from '../../state/dates.ts';
import { formatInt } from '../../state/format.ts';
import { defaultPortionLabel, foodById, nutritionFor, searchFoods, sortFoods, type NewFood } from '../../state/mock-store.ts';
import { SearchIcon } from '../icons/icons.tsx';
import ui from '../primitives/primitives.module.css';
import styles from './log-panel.module.css';

type DraftKey = 'baseGrams' | 'kcal' | 'protein' | 'carbs' | 'fat';
/** Numbers stay as text while typing so decimals ("3,5") can be entered. */
type FoodDraft = { name: string } & Record<DraftKey, string>;
const EMPTY_FOOD: FoodDraft = { name: '', baseGrams: '100', kcal: '', protein: '', carbs: '', fat: '' };

function toNumber(text: string): number {
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function toNewFood(draft: FoodDraft): NewFood {
  const baseGrams = toNumber(draft.baseGrams);
  return {
    name: draft.name,
    baseLabel: `${baseGrams} g`,
    baseGrams,
    unit: 'g',
    kcal: toNumber(draft.kcal),
    protein: toNumber(draft.protein),
    carbs: toNumber(draft.carbs),
    fat: toNumber(draft.fat),
    fiber: 0,
  };
}

function useClock(): string {
  const [now, setNow] = useState(() => localTime(new Date()));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(localTime(new Date())), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function LogPanel({ state, dispatch }: ViewProps) {
  const [query, setQuery] = useState('');
  const [pickingTime, setPickingTime] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<FoodDraft>(EMPTY_FOOD);
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const now = useClock();
  const time = state.logTime ?? now;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== '/' || target?.closest('input, textarea')) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const results = (query.trim() ? searchFoods(state.foods, query) : sortFoods(state.foods, 'frequent')).slice(0, 6);
  const stagedIds = new Set(state.staging.map((item) => item.foodId));

  const submitFood = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.name.trim()) return;
    dispatch({ type: 'createFood', food: toNewFood(draft), stage: true });
    setDraft(EMPTY_FOOD);
    setCreating(false);
  };

  const numberField = (key: DraftKey, label: string) => (
    <label className={ui.field}>
      {label}
      <input
        className={ui.fieldInput}
        inputMode="decimal"
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </label>
  );

  return (
    <aside aria-label="Registrar" className={`${ui.card} ${styles.panel}`}>
      <h2 className={ui.panelTitle}>Registrar</h2>
      <label className={ui.search}>
        <SearchIcon />
        <input
          ref={searchRef}
          type="search"
          aria-label="Buscar alimento"
          placeholder="Buscar alimento"
          className={ui.searchInput}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <kbd className={styles.kbd}>/</kbd>
      </label>

      <div className={styles.chips}>
        <button
          type="button"
          className={state.logTime === null ? `${ui.chip} ${ui.chipActive}` : ui.chip}
          onClick={() => {
            dispatch({ type: 'setLogTime', time: null });
            setPickingTime(false);
          }}
        >
          Ahora · {now}
        </button>
        {pickingTime || state.logTime !== null ? (
          <input
            type="time"
            aria-label="Otra hora"
            className={`${ui.chip} ${state.logTime !== null ? ui.chipActive : ''}`}
            value={state.logTime ?? now}
            onChange={(event) => dispatch({ type: 'setLogTime', time: event.target.value || null })}
          />
        ) : (
          <button type="button" className={ui.chip} onClick={() => setPickingTime(true)}>Otra hora</button>
        )}
        <button type="button" className={creating ? `${ui.chip} ${ui.chipActive}` : ui.chip} aria-expanded={creating} onClick={() => setCreating((value) => !value)}>
          Crear alimento
        </button>
      </div>

      {creating && (
        <form className={ui.inset} onSubmit={submitFood}>
          <div className={ui.label}>Nuevo alimento · valores por porción base</div>
          <label className={ui.field}>
            Nombre
            <input className={ui.fieldInput} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <div className={styles.formGrid}>
            {numberField('baseGrams', 'Porción base (g)')}
            {numberField('kcal', 'Calorías')}
            {numberField('protein', 'Proteína (g)')}
            {numberField('carbs', 'Carbohidratos (g)')}
            {numberField('fat', 'Grasa (g)')}
          </div>
          <button type="submit" className={ui.buttonPrimary} disabled={!draft.name.trim() || !(toNumber(draft.baseGrams) > 0)}>
            Crear y agregar
          </button>
        </form>
      )}

      <div className={ui.label}>{query.trim() ? 'Resultados' : 'Frecuentes'}</div>
      {results.length === 0 && <div className={ui.eyebrow}>Sin resultados para “{query}”.</div>}
      <div>
        {results.map((food) => {
          const staged = stagedIds.has(food.id);
          const portion = food.portions[0] ?? { label: food.baseLabel, grams: food.baseGrams };
          return (
            <div key={food.id} className={styles.result}>
              <div className={styles.resultBody}>
                <div className={styles.resultName}>{food.name}</div>
                <div className={`${ui.num} ${ui.eyebrow}`}>
                  {portion.grams} {food.unit} · {formatInt(nutritionFor(food, portion.grams).kcal)} kcal
                  {food.uses > 15 ? ' · frecuente' : food.lastUsed === state.todayId ? ' · reciente' : ''}
                </div>
              </div>
              <button
                type="button"
                aria-label={staged ? 'Quitar de la lista' : 'Agregar'}
                aria-pressed={staged}
                className={staged ? `${styles.toggle} ${styles.toggleOn}` : styles.toggle}
                onClick={() => dispatch({ type: 'toggleStaged', foodId: food.id })}
              >
                {staged ? '✓' : '+'}
              </button>
            </div>
          );
        })}
      </div>

      {state.staging.length > 0 && (
        <div className={ui.inset}>
          <div className={ui.label}>Por agregar ({state.staging.length})</div>
          {state.staging.map((item) => {
            const food = foodById(state, item.foodId);
            if (!food) return null;
            return (
              <div key={item.foodId} className={styles.staged}>
                <div className={styles.stagedHead}>
                  <span>{food.name} · {item.portionLabel}</span>
                  <button type="button" className={ui.linkButton} aria-expanded={adjusting === item.foodId} onClick={() => setAdjusting(adjusting === item.foodId ? null : item.foodId)}>
                    {adjusting === item.foodId ? 'Listo' : 'Ajustar'}
                  </button>
                </div>
                {adjusting === item.foodId && (
                  <div className={styles.adjust}>
                    {[...food.portions, { label: food.baseLabel, grams: food.baseGrams }].map((portion) => (
                      <button
                        key={portion.label}
                        type="button"
                        className={portion.grams === item.grams ? `${ui.chip} ${ui.chipActive}` : ui.chip}
                        onClick={() => dispatch({ type: 'adjustStaged', foodId: food.id, grams: portion.grams, portionLabel: portion.label })}
                      >
                        {portion.label}
                      </button>
                    ))}
                    <label className={styles.grams}>
                      <input
                        className={ui.fieldInput}
                        inputMode="decimal"
                        aria-label={`Cantidad de ${food.name} en ${food.unit}`}
                        value={item.grams}
                        onChange={(event) => {
                          const grams = Number(event.target.value.replace(',', '.'));
                          dispatch({ type: 'adjustStaged', foodId: food.id, grams, portionLabel: defaultPortionLabel(food, grams) });
                        }}
                      />
                      {food.unit}
                    </label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <button
        type="button"
        className={ui.buttonPrimary}
        disabled={state.staging.length === 0}
        onClick={() => {
          dispatch({ type: 'commitStaging', nowTime: now });
          setAdjusting(null);
          setPickingTime(false);
        }}
      >
        Agregar ({state.staging.length}) a las {time}
      </button>
    </aside>
  );
}
