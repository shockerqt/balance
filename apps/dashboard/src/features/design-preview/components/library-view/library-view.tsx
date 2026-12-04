import { useState, type FormEvent } from 'react';
import type { ViewProps } from '../../types.ts';
import { shortDayMonth } from '../../state/dates.ts';
import { formatAmount } from '../../state/format.ts';
import { searchFoods, sortFoods, type Food, type LibrarySort, type NewFood } from '../../state/mock-store.ts';
import { SearchIcon } from '../icons/icons.tsx';
import ui from '../primitives/primitives.module.css';
import styles from './library-view.module.css';

const SORTS: { sort: LibrarySort; label: string }[] = [
  { sort: 'frequent', label: 'Frecuentes' },
  { sort: 'alpha', label: 'A–Z' },
  { sort: 'recent', label: 'Recientes' },
];

type NumericKey = 'kcal' | 'protein' | 'carbs' | 'fat' | 'fiber';
/** Numeric fields stay as text while editing so decimals like "3," can be typed. */
type Draft = { name: string; baseLabel: string } & Record<NumericKey, string>;

function toDraft(food: Food): Draft {
  const text = (value: number) => String(value).replace('.', ',');
  return {
    name: food.name,
    baseLabel: food.baseLabel,
    kcal: text(food.kcal),
    protein: text(food.protein),
    carbs: text(food.carbs),
    fat: text(food.fat),
    fiber: text(food.fiber),
  };
}

function parseNumber(text: string): number {
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

interface FoodSheetProps extends ViewProps {
  food: Food;
  onDeleted: () => void;
}

function FoodSheet({ state, dispatch, food, onDeleted }: FoodSheetProps) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(food));
  const [portionLabel, setPortionLabel] = useState('');
  const [portionGrams, setPortionGrams] = useState('');
  const [addingPortion, setAddingPortion] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = (event: FormEvent) => {
    event.preventDefault();
    const patch: Partial<NewFood> = {
      name: draft.name,
      baseLabel: draft.baseLabel,
      kcal: parseNumber(draft.kcal),
      protein: parseNumber(draft.protein),
      carbs: parseNumber(draft.carbs),
      fat: parseNumber(draft.fat),
      fiber: parseNumber(draft.fiber),
    };
    dispatch({ type: 'updateFood', foodId: food.id, patch });
  };

  const addPortion = () => {
    const grams = parseNumber(portionGrams);
    if (!portionLabel.trim() || !(grams > 0)) return;
    dispatch({ type: 'addPortion', foodId: food.id, portion: { label: portionLabel, grams } });
    setPortionLabel('');
    setPortionGrams('');
    setAddingPortion(false);
  };

  const numeric = (key: NumericKey, label: string, dot?: string) => (
    <label className={ui.field}>
      <span>
        {dot && <span aria-hidden="true" className={`${ui.dot} ${dot}`} />}
        {label}
      </span>
      <input
        className={ui.fieldInput}
        inputMode="decimal"
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </label>
  );

  return (
    <form aria-label="Ficha de alimento" className={`${ui.card} ${styles.sheet}`} onSubmit={save}>
      <div className={ui.label}>Ficha de alimento</div>
      <h2 className={ui.panelTitle}>{food.name}</h2>
      <label className={ui.field}>
        Nombre
        <input className={ui.fieldInput} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <div className={ui.eyebrow}>Los valores son por porción base</div>
      <div className={styles.grid}>
        <label className={ui.field}>
          Porción base
          <input className={ui.fieldInput} value={draft.baseLabel} onChange={(event) => setDraft({ ...draft, baseLabel: event.target.value })} />
        </label>
        {numeric('kcal', 'Calorías')}
        {numeric('protein', 'Proteína (g)', ui.dotProtein)}
        {numeric('carbs', 'Carbohidratos (g)', ui.dotCarbs)}
        {numeric('fat', 'Grasa (g)', ui.dotFat)}
        {numeric('fiber', 'Fibra (g)')}
      </div>
      <div className={ui.inset}>
        <div className={ui.label}>Porciones guardadas</div>
        <div className={styles.portions}>
          {food.portions.map((portion) => (
            <span key={portion.label} className={styles.portion}>
              {portion.label} · {portion.grams} {food.unit}
              <button
                type="button"
                aria-label={`Quitar porción ${portion.label}`}
                className={styles.portionRemove}
                onClick={() => dispatch({ type: 'removePortion', foodId: food.id, label: portion.label })}
              >
                ×
              </button>
            </span>
          ))}
          {!addingPortion && (
            <button type="button" className={styles.portionAdd} onClick={() => setAddingPortion(true)}>+ Porción</button>
          )}
        </div>
        {addingPortion && (
          <div className={styles.portionForm}>
            <input className={ui.fieldInput} aria-label="Nombre de la porción" placeholder="1 taza" value={portionLabel} onChange={(event) => setPortionLabel(event.target.value)} />
            <input className={ui.fieldInput} aria-label={`Cantidad en ${food.unit}`} placeholder={food.unit} inputMode="decimal" value={portionGrams} onChange={(event) => setPortionGrams(event.target.value)} />
            <button type="button" className={ui.chip} onClick={addPortion}>Guardar</button>
            <button type="button" className={ui.chip} onClick={() => setAddingPortion(false)}>Cancelar</button>
          </div>
        )}
      </div>
      <div className={ui.eyebrow}>
        Usado {food.uses} {food.uses === 1 ? 'vez' : 'veces'}
        {food.lastUsed ? ` · último ${food.lastUsed === state.todayId ? 'hoy' : shortDayMonth(food.lastUsed)}` : ''}
      </div>
      <button type="submit" className={ui.buttonPrimary}>Guardar cambios</button>
      {confirmDelete ? (
        <div className={styles.confirm}>
          <span className={ui.eyebrow}>¿Eliminar “{food.name}”? Las entradas del diario quedan sin alimento.</span>
          <button type="button" className={`${ui.button} ${ui.buttonGhost}`} onClick={() => setConfirmDelete(false)}>Cancelar</button>
          <button
            type="button"
            className={`${ui.button} ${ui.buttonGhost} ${ui.buttonDanger}`}
            onClick={() => {
              dispatch({ type: 'deleteFood', foodId: food.id });
              onDeleted();
            }}
          >
            Eliminar
          </button>
        </div>
      ) : (
        <button type="button" className={`${ui.button} ${ui.buttonGhost} ${ui.buttonDanger}`} onClick={() => setConfirmDelete(true)}>
          Eliminar alimento
        </button>
      )}
    </form>
  );
}

export function LibraryView({ state, dispatch }: ViewProps) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LibrarySort>('frequent');
  const [selectedId, setSelectedId] = useState<string | null>(() => sortFoods(state.foods, 'frequent')[0]?.id ?? null);
  const foods = sortFoods(searchFoods(state.foods, query), sort);
  const selected = state.foods.find((food) => food.id === selectedId) ?? null;

  const createFood = () => {
    dispatch({
      type: 'createFood',
      stage: false,
      food: { name: 'Nuevo alimento', baseLabel: '100 g', baseGrams: 100, unit: 'g', kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 },
    });
    setSelectedId(`f${state.nextId}`);
    setQuery('');
  };

  return (
    <main className={styles.main}>
      <section aria-label="Alimentos" className={styles.list}>
        <header className={ui.pageHeader}>
          <div>
            <div className={ui.eyebrow}>{state.foods.length} alimentos guardados</div>
            <h1 className={ui.pageTitle}>Biblioteca</h1>
          </div>
          <div className={styles.actions}>
            <button type="button" className={ui.button} disabled title="Disponible cuando se conecte la sincronización">
              Importar MacroFactor
            </button>
            <button type="button" className={`${ui.buttonPrimary} ${styles.create}`} onClick={createFood}>+ Crear alimento</button>
          </div>
        </header>

        <div className={styles.filters}>
          <label className={`${ui.search} ${styles.search}`}>
            <SearchIcon />
            <input
              type="search"
              placeholder="Buscar en la biblioteca"
              aria-label="Buscar en la biblioteca"
              className={ui.searchInput}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className={styles.sorts} role="group" aria-label="Ordenar">
            {SORTS.map((option) => (
              <button
                key={option.sort}
                type="button"
                aria-pressed={sort === option.sort}
                className={sort === option.sort ? `${ui.chip} ${ui.chipActive}` : ui.chip}
                onClick={() => setSort(option.sort)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={styles.first}>Alimento</th>
                <th>Porción base</th>
                <th className={styles.right}>kcal</th>
                <th className={styles.right}>P</th>
                <th className={styles.right}>C</th>
                <th className={`${styles.right} ${styles.last}`}>G</th>
              </tr>
            </thead>
            <tbody>
              {foods.map((food) => (
                <tr
                  key={food.id}
                  className={food.id === selectedId ? `${styles.row} ${styles.rowSelected}` : styles.row}
                  aria-selected={food.id === selectedId}
                  tabIndex={0}
                  onClick={() => setSelectedId(food.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedId(food.id);
                    }
                  }}
                >
                  <td className={`${styles.first} ${styles.name}`}>{food.name}</td>
                  <td className={styles.muted}>{food.baseLabel}</td>
                  <td className={`${ui.num} ${styles.right} ${styles.kcal}`}>{formatAmount(food.kcal)}</td>
                  <td className={`${ui.num} ${styles.right}`}>{formatAmount(food.protein)}</td>
                  <td className={`${ui.num} ${styles.right}`}>{formatAmount(food.carbs)}</td>
                  <td className={`${ui.num} ${styles.right} ${styles.last}`}>{formatAmount(food.fat)}</td>
                </tr>
              ))}
              {foods.length === 0 && (
                <tr>
                  <td colSpan={6} className={`${styles.first} ${styles.muted}`}>Sin alimentos para “{query}”.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {selected ? (
        <FoodSheet key={selected.id} state={state} dispatch={dispatch} food={selected} onDeleted={() => setSelectedId(null)} />
      ) : (
        <aside aria-label="Ficha de alimento" className={`${ui.card} ${styles.sheet}`}>
          <div className={ui.label}>Ficha de alimento</div>
          <div className={ui.eyebrow}>Selecciona un alimento de la tabla para editarlo.</div>
        </aside>
      )}
    </main>
  );
}
