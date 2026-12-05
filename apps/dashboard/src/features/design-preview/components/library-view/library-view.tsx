import { Button } from '@base-ui/react/button';
import { Input } from '@base-ui/react/input';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { useRef, useState } from 'react';
import { SearchIcon } from '../icons/icons.tsx';
import { FoodSheet } from './food-sheet.tsx';
import { formatAmount } from '../../state/format.ts';
import { searchFoods, sortFoods, type LibrarySort } from '../../state/mock-store.ts';
import type { ViewProps } from '../../types.ts';
import ui from '../primitives/primitives.module.css';
import styles from './library-view.module.css';

const SORTS: { sort: LibrarySort; label: string }[] = [
  { sort: 'frequent', label: 'Frecuentes' },
  { sort: 'alpha', label: 'A–Z' },
  { sort: 'recent', label: 'Recientes' },
];

type Editor = { kind: 'new' } | { kind: 'existing'; id: string };

export function LibraryView({ state, dispatch, writeBlocked }: ViewProps) {
  const main = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LibrarySort>('frequent');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(60);
  const foods = sortFoods(searchFoods(state.foods, query), sort);
  const selected = editor?.kind === 'existing' ? state.foods.find((food) => food.id === editor.id) : undefined;

  const open = (next: Editor, trigger: HTMLElement) => {
    opener.current = trigger;
    setNotice('');
    setEditor(next);
  };

  const close = () => {
    setEditor(null);
    requestAnimationFrame(() => {
      const target = opener.current?.isConnected ? opener.current : search.current;
      target?.focus({ preventScroll: true });
    });
  };

  return (
    <main ref={main} className={styles.main}>
      <section aria-label="Alimentos" className={styles.catalog}>
        <header className={`${ui.pageHeader} ${styles.catalogHeader}`}>
          <div>
            <h1 className={ui.pageTitle}>Biblioteca</h1>
            <p className={styles.count}>{state.foods.length} {state.foods.length === 1 ? 'alimento guardado' : 'alimentos guardados'}</p>
          </div>
          <Button
            type="button"
            className={`${ui.buttonPrimary} ${styles.create}`}
            onClick={(event) => open({ kind: 'new' }, event.currentTarget)}
          >
            <span aria-hidden="true">+</span> Crear alimento
          </Button>
        </header>

        <div className={styles.filters}>
          <label className={`${ui.search} ${styles.search}`}>
            <SearchIcon />
            <Input
              ref={search}
              type="search"
              placeholder="Buscar alimentos"
              aria-label="Buscar en la biblioteca"
              className={ui.searchInput}
              value={query}
              onValueChange={(value) => { setQuery(value); setLimit(60); setNotice(''); }}
            />
          </label>
          <ToggleGroup
            className={`${ui.segmented} ${styles.sorts}`}
            aria-label="Ordenar"
            value={[sort]}
            onValueChange={([next]) => { if (next) { setSort(next); setLimit(60); } }}
          >
            {SORTS.map((option) => (
              <Toggle key={option.sort} value={option.sort} className={ui.segment}>{option.label}</Toggle>
            ))}
          </ToggleGroup>
        </div>

        <div className={styles.status} role="status">{notice}</div>

        {foods.length ? (
          <ul className={styles.foodList} aria-label="Alimentos de la biblioteca">
            {foods.slice(0, limit).map((food) => (
              <li key={food.id} className={styles.foodItem}>
                <Button
                  type="button"
                  aria-label={food.name}
                  aria-describedby={`library-nutrition-${food.id}`}
                  aria-haspopup="dialog"
                  className={styles.foodRow}
                  onClick={(event) => open({ kind: 'existing', id: food.id }, event.currentTarget)}
                >
                  <span className={styles.identity}>
                    <span className={styles.foodName}>{food.name}</span>
                    <span className={styles.basePortion}>{food.baseLabel}</span>
                  </span>
                  <span className={styles.energy} id={`library-nutrition-${food.id}`}>
                    <strong>{formatAmount(food.kcal)}</strong> kcal
                  </span>
                  <span className={styles.macros}>
                    <span><abbr title="Proteína">P</abbr> {formatAmount(food.protein)} g</span>
                    <span><abbr title="Carbohidratos">C</abbr> {formatAmount(food.carbs)} g</span>
                    <span><abbr title="Grasa">G</abbr> {formatAmount(food.fat)} g</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <div className={styles.empty}>
            {query.trim() ? <>No hay alimentos que coincidan con «{query.trim()}».</> : 'Tu biblioteca está vacía.'}
          </div>
        )}
        {foods.length > limit && (
          <Button type="button" className={ui.button} onClick={() => setLimit(limit + 60)}>Mostrar más</Button>
        )}
      </section>

      {editor && (editor.kind === 'new' || selected) && (
        <FoodSheet
          key={selected?.id ?? 'new'}
          container={main}
          food={selected}
          dispatch={dispatch}
          writeBlocked={writeBlocked}
          connected={writeBlocked !== undefined}
          onClose={close}
          onComplete={(message) => { if (writeBlocked === undefined) setNotice(message); close(); }}
        />
      )}
    </main>
  );
}
