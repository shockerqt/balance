import { Checkbox } from '@base-ui/react/checkbox';
import { Toolbar } from '@base-ui/react/toolbar';
import { Button } from '@base-ui/react/button';
import { useLayoutEffect, useRef, useState } from 'react';
import { DiaryEntryEditor } from './diary-entry-editor.tsx';
import { usePressSelection } from './use-press-selection.ts';
import type { ViewProps } from '../../types.ts';
import {
  addDays,
  dayNumber,
  longDate,
  relativeDayTitle,
  weekdayInitial,
  weekOf,
} from '../../state/dates.ts';
import { formatInt } from '../../state/format.ts';
import { datesWithEntries, dayTotals, entryNutrition, foodById, groupsByHour, type DiaryEntry } from '../../state/mock-store.ts';
import { LogPanel } from '../log-panel/log-panel.tsx';
import ui from '../primitives/primitives.module.css';
import styles from './diary-view.module.css';

type TrayMode = 'copy' | 'move';

function percent(value: number, goal: number): number {
  return goal > 0 ? Math.min(100, Math.round((value / goal) * 100)) : 0;
}

export function DiaryView({ state, dispatch, writeBlocked }: ViewProps) {
  const main = useRef<HTMLElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [pickingDate, setPickingDate] = useState(false);
  const [trayMode, setTrayMode] = useState<TrayMode | null>(null);
  const [choosingHour, setChoosingHour] = useState(false);
  const [showRegister, setShowRegister] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pasteTime, setPasteTime] = useState('12:00');

  const selectionCount = state.selection.length;
  const hasSelection = selectionCount > 0;
  const sourceDate = state.entries.find((entry) => state.selection.includes(entry.id))?.dateId;
  const carrying = Boolean(sourceDate && (sourceDate !== state.dateId || trayMode));
  const actionLabel = trayMode === 'move' ? 'Mover' : 'Copiar';
  const editing = state.entries.find((entry) => entry.id === editingId);
  const editingFood = editing && (editing.historicalFood ?? foodById(state, editing.foodId));
  const totals = dayTotals(state, state.dateId);
  const groups = groupsByHour(state, state.dateId);
  const logged = datesWithEntries(state);
  const dayTitle = relativeDayTitle(state.dateId, state.todayId);
  const dateLabel = longDate(state.dateId);
  const remaining = state.goals.kcal - totals.kcal;
  const macros = [
    { name: 'Proteína', value: totals.protein, goal: state.goals.protein, color: 'var(--bal-protein)' },
    { name: 'Carbohidratos', value: totals.carbs, goal: state.goals.carbs, color: 'var(--bal-carbs)' },
    { name: 'Grasa', value: totals.fat, goal: state.goals.fat, color: 'var(--bal-fat)' },
    { name: 'Fibra', value: totals.fiber, goal: state.goals.fiber, color: 'var(--bal-ink2)' },
  ];

  useLayoutEffect(() => {
    const diary = main.current;
    const bar = toolbar.current;
    if (!hasSelection || !diary || !bar) return;

    const reserveToolbarSpace = () => {
      const height = Math.ceil(bar.getBoundingClientRect().height);
      diary.style.setProperty('--selection-toolbar-height', `${height}px`);
    };
    reserveToolbarSpace();
    const observer = new ResizeObserver(reserveToolbarSpace);
    observer.observe(bar);

    return () => {
      observer.disconnect();
      diary.style.removeProperty('--selection-toolbar-height');
    };
  }, [hasSelection]);

  const navigate = (dateId: string) => {
    setChoosingHour(false);
    dispatch({ type: 'selectDate', dateId });
  };

  const toggle = (entryIds: string[]) => {
    setTrayMode(null);
    setChoosingHour(false);
    dispatch({ type: 'toggleGroup', dateId: state.dateId, entryIds });
  };

  const clear = () => {
    setTrayMode(null);
    setChoosingHour(false);
    dispatch({ type: 'clearSelection' });
  };

  const paste = (time?: string) => {
    if (dispatch({ type: trayMode === 'move' ? 'moveSelected' : 'copySelected', toDateId: state.dateId, time }) === false) return;
    setTrayMode(null);
    setChoosingHour(false);
  };

  return (
    <main ref={main} className={`${styles.main} ${hasSelection ? styles.withSelection : ''}`}>
      <section aria-label="Diario del día" className={styles.diary}>
        <header className={ui.pageHeader}>
          <h1 className={ui.pageTitle} aria-label={dayTitle}>
            <Button
              type="button"
              className={styles.todayLink}
              aria-label={`Volver a hoy · ${dateLabel}`}
              title="Volver a hoy"
              onClick={() => {
                setPickingDate(false);
                navigate(state.todayId);
              }}
            >
              <span className={`${ui.eyebrow} ${styles.headerDate}`}>{dateLabel}</span>
              <span>{dayTitle}</span>
            </Button>
          </h1>
          <div className={styles.dateNav}>
            <Button type="button" aria-label="Día anterior" className={ui.iconButton} onClick={() => navigate(addDays(state.dateId, -1))}>‹</Button>
            {pickingDate ? (
              <input
                type="date"
                aria-label="Elegir fecha"
                className={ui.fieldInput}
                value={state.dateId}
                autoFocus
                onChange={(event) => {
                  if (event.target.value) navigate(event.target.value);
                }}
                onBlur={() => setPickingDate(false)}
              />
            ) : (
              <Button type="button" className={ui.button} onClick={() => setPickingDate(true)}>Elegir fecha</Button>
            )}
            <Button type="button" aria-label="Día siguiente" className={ui.iconButton} onClick={() => navigate(addDays(state.dateId, 1))}>›</Button>
          </div>
        </header>

        <Button
          type="button"
          className={`${ui.buttonPrimary} ${styles.registerAction}`}
          aria-expanded={showRegister}
          aria-controls="diary-register"
          onClick={() => setShowRegister(!showRegister)}
        >
          {showRegister ? 'Cerrar registro' : '+ Registrar alimento'}
        </Button>
        <div id="diary-register" className={`${styles.registerSlot} ${showRegister ? styles.registerOpen : ''}`}>
          <LogPanel state={state} dispatch={dispatch} writeBlocked={writeBlocked} />
        </div>
        <div role="list" aria-label="Semana" className={styles.week}>
          {weekOf(state.dateId).map((dateId) => {
            const variant = dateId === state.dateId ? styles.dayActive : logged.has(dateId) ? styles.dayLogged : styles.dayEmpty;
            return (
              <div role="listitem" key={dateId}>
                <Button
                  type="button"
                  aria-label={longDate(dateId)}
                  aria-pressed={dateId === state.dateId}
                  className={`${styles.day} ${variant}`}
                  onClick={() => navigate(dateId)}
                >
                  <span className={styles.dayInitial}>{weekdayInitial(dateId)}</span>
                  <span className={`${ui.display} ${styles.dayNumber}`}>{dayNumber(dateId)}</span>
                </Button>
              </div>
            );
          })}
        </div>

        <div className={`${ui.card} ${styles.totals}`}>
          <div className={styles.calories}>
            <div className={styles.caloriesTitle}>Calorías</div>
            <div className={styles.caloriesValue}>
              <span className={`${ui.display} ${styles.bigNumber}`}>{formatInt(totals.kcal)}</span>
              <span className={ui.eyebrow}>de {formatInt(state.goals.kcal)} kcal</span>
            </div>
            <div className={styles.calorieTrack}>
              <div className={styles.calorieFill} style={{ width: `${percent(totals.kcal, state.goals.kcal)}%` }} />
            </div>
            <div className={ui.eyebrow}>
              {remaining >= 0 ? `Quedan ${formatInt(remaining)} kcal` : `Excedido por ${formatInt(-remaining)} kcal`}
            </div>
          </div>
          <div className={styles.macros}>
            {macros.map((macro) => (
              <div key={macro.name} className={styles.macro}>
                <div className={styles.macroHead}>
                  <span>{macro.name}</span>
                  <span className={`${ui.num} ${styles.macroValue}`}>
                    {formatInt(macro.value)} / {formatInt(macro.goal)} g
                  </span>
                </div>
                <div className={ui.meter}>
                  <div className={ui.meterFill} style={{ width: `${percent(macro.value, macro.goal)}%`, background: macro.color }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {groups.length === 0 && (
          <div className={`${ui.card} ${styles.empty}`}>Sin registros este día. Usa el panel Registrar para agregar alimentos.</div>
        )}

        {groups.map((group) => (
          <div key={group.id} className={styles.group}>
            <DiaryGroupHeader
              time={group.time}
              totals={group.totals}
              selecting={selectionCount > 0 && !carrying}
              selected={group.entries.every((entry) => state.selection.includes(entry.id))}
              onToggle={() => toggle(group.entries.map((entry) => entry.id))}
              onPaste={carrying ? () => paste(group.time) : undefined}
              writeBlocked={writeBlocked}
              actionLabel={actionLabel}
            />
            {group.entries.map((entry) => {
              const food = entry.historicalFood ?? foodById(state, entry.foodId);
              return (
                <DiaryFoodRow
                  key={entry.id}
                  entry={entry}
                  name={food?.name ?? 'Alimento eliminado'}
                  nutrition={entryNutrition(state, entry)}
                  selected={!carrying && state.selection.includes(entry.id)}
                  selecting={selectionCount > 0 && !carrying}
                  editable={Boolean(food)}
                  diaryMacros={state.diaryMacros !== false}
                  onEdit={() => setEditingId(entry.id)}
                  onToggle={() => toggle([entry.id])}
                />
              );
            })}
          </div>
        ))}
      </section>

      {hasSelection && (
        <div className={styles.batchDock}>
          <Toolbar.Root ref={toolbar} className={styles.batchBar} aria-label="Acciones de selección">
            <span className={styles.batchCount}>
              {carrying
                ? `${selectionCount} ${selectionCount === 1 ? 'alimento' : 'alimentos'} para ${actionLabel.toLowerCase()}`
                : `${selectionCount} ${selectionCount === 1 ? 'seleccionado' : 'seleccionados'}`}
            </span>
            {choosingHour ? (
              <>
                <label className={styles.batchTarget}>
                  Hora de destino
                  <Toolbar.Input type="time" value={pasteTime} onChange={(event) => setPasteTime(event.target.value)} />
                </label>
                <Toolbar.Button type="button" className={styles.batchButton} onClick={() => setChoosingHour(false)}>Cancelar</Toolbar.Button>
                <Toolbar.Button type="button" className={styles.batchPrimary} disabled={!pasteTime || writeBlocked} onClick={() => paste(pasteTime)}>{actionLabel}</Toolbar.Button>
              </>
            ) : carrying ? (
              <>
                <Toolbar.Button type="button" className={styles.batchButton} onClick={clear}>Cancelar</Toolbar.Button>
                <Toolbar.Button type="button" className={styles.batchButton} onClick={() => setChoosingHour(true)}>Otra hora</Toolbar.Button>
                <Toolbar.Button type="button" className={styles.batchPrimary} disabled={writeBlocked} onClick={() => paste()}>{actionLabel} aquí</Toolbar.Button>
              </>
            ) : (
              <>
                <Toolbar.Button type="button" className={styles.batchClose} aria-label="Limpiar selección" onClick={clear}>×</Toolbar.Button>
                <Toolbar.Button type="button" className={styles.batchButton} onClick={() => setTrayMode('copy')}>Copiar a…</Toolbar.Button>
                <Toolbar.Button type="button" className={styles.batchButton} onClick={() => setTrayMode('move')}>Mover a…</Toolbar.Button>
                <Toolbar.Button type="button" className={styles.batchPrimary} disabled={writeBlocked} onClick={() => dispatch({ type: 'deleteSelected' })}>Eliminar</Toolbar.Button>
              </>
            )}
          </Toolbar.Root>
        </div>
      )}
      {editing && editingFood && (
        <DiaryEntryEditor
          key={editing.id}
          container={main}
          entry={editing}
          food={editingFood}
          dispatch={dispatch}
          writeBlocked={writeBlocked}
          onClose={() => {
            setEditingId(null);
            requestAnimationFrame(() => document.getElementById(`edit-${editing.id}`)?.focus({ preventScroll: true }));
          }}
        />
      )}
    </main>
  );
}

interface DiaryFoodRowProps {
  entry: DiaryEntry;
  name: string;
  nutrition: ReturnType<typeof entryNutrition>;
  selected: boolean;
  selecting: boolean;
  editable: boolean;
  diaryMacros: boolean;
  onEdit: () => void;
  onToggle: () => void;
}

function DiaryFoodRow({ entry, name, nutrition, selected, selecting, editable, diaryMacros, onEdit, onToggle }: DiaryFoodRowProps) {
  const press = usePressSelection(onToggle, selecting ? onToggle : editable ? onEdit : undefined);

  return (
    <div className={`${styles.row} ${selected ? styles.rowSelected : ''}`}>
      <Checkbox.Root
        aria-label={`Seleccionar ${name}`}
        className={styles.checkboxTarget}
        checked={selected}
        onCheckedChange={onToggle}
      >
        <span className={styles.checkbox} aria-hidden="true">
          <Checkbox.Indicator className={styles.checkmark} />
        </span>
      </Checkbox.Root>
      <Button
        id={`edit-${entry.id}`}
        type="button"
        className={styles.rowContent}
        aria-label={selecting ? `${selected ? 'Deseleccionar' : 'Seleccionar'} ${name}` : `Editar ${name}, ${entry.portionLabel}`}
        aria-pressed={selecting ? selected : undefined}
        disabled={!editable && !selecting}
        {...press}
      >
        <span className={styles.rowBody}>
          <span className={styles.rowName}>{name}</span>
          <span className={`${ui.num} ${ui.eyebrow}`}>
            {entry.portionLabel}{diaryMacros && <> · P {formatInt(nutrition.protein)} · C {formatInt(nutrition.carbs)} · G {formatInt(nutrition.fat)}</>}
          </span>
        </span>
        <span className={`${ui.num} ${styles.rowKcal}`}>{formatInt(nutrition.kcal)}</span>
      </Button>
    </div>
  );
}

interface DiaryGroupHeaderProps {
  time: string;
  totals: ReturnType<typeof entryNutrition>;
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onPaste?: () => void;
  writeBlocked?: boolean;
  actionLabel: string;
}

function DiaryGroupHeader({ time, totals, selecting, selected, onToggle, onPaste, writeBlocked, actionLabel }: DiaryGroupHeaderProps) {
  const press = usePressSelection(onToggle, onToggle);

  return (
    <div className={styles.groupHead}>
      {onPaste ? (
        <span className={`${ui.display} ${styles.groupTime}`}>{time}</span>
      ) : (
        <Button
          type="button"
          className={`${ui.display} ${styles.groupTime} ${styles.groupAction}`}
          aria-label={`${selected ? 'Deseleccionar' : 'Seleccionar'} grupo de las ${time}`}
          aria-pressed={selecting ? selected : undefined}
          {...press}
        >{time}</Button>
      )}
      <div className={`${ui.num} ${ui.eyebrow} ${styles.groupNutrition}`}>
        <span className={styles.groupCalories}>{formatInt(totals.kcal)} kcal</span>
        <dl className={styles.groupMacros} aria-label="Macros del grupo">
          <div><dt><abbr title="Proteína">P</abbr></dt><dd>{formatInt(totals.protein)} g</dd></div>
          <div><dt><abbr title="Carbohidratos">C</abbr></dt><dd>{formatInt(totals.carbs)} g</dd></div>
          <div><dt><abbr title="Grasa">G</abbr></dt><dd>{formatInt(totals.fat)} g</dd></div>
        </dl>
      </div>
      {onPaste && (
        <Button type="button" className={`${ui.button} ${styles.pasteAtHour}`} disabled={writeBlocked} onClick={onPaste}>
          {actionLabel} a las {time}
        </Button>
      )}
    </div>
  );
}
