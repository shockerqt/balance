import { useState } from 'react';
import type { ViewProps } from '../../types.ts';
import {
  addDays,
  dayNumber,
  longDate,
  relativeDayTitle,
  weekdayInitial,
  weekOf,
} from '../../state/dates.ts';
import { formatAmount, formatInt } from '../../state/format.ts';
import { datesWithEntries, dayTotals, entryNutrition, foodById, groupsByHour } from '../../state/mock-store.ts';
import { LogPanel } from '../log-panel/log-panel.tsx';
import ui from '../primitives/primitives.module.css';
import styles from './diary-view.module.css';

type BatchMode = 'copy' | 'move' | null;

function percent(value: number, goal: number): number {
  return goal > 0 ? Math.min(100, Math.round((value / goal) * 100)) : 0;
}

export function DiaryView({ state, dispatch }: ViewProps) {
  const [pickingDate, setPickingDate] = useState(false);
  const [batchMode, setBatchMode] = useState<BatchMode>(null);
  const [batchTarget, setBatchTarget] = useState(() => addDays(state.dateId, 1));
  const [showDetail, setShowDetail] = useState(false);

  const totals = dayTotals(state, state.dateId);
  const groups = groupsByHour(state, state.dateId);
  const logged = datesWithEntries(state);
  const remaining = state.goals.kcal - totals.kcal;
  const macros = [
    { name: 'Proteína', value: totals.protein, goal: state.goals.protein, color: 'var(--bal-protein)' },
    { name: 'Carbohidratos', value: totals.carbs, goal: state.goals.carbs, color: 'var(--bal-carbs)' },
    { name: 'Grasa', value: totals.fat, goal: state.goals.fat, color: 'var(--bal-fat)' },
    { name: 'Fibra', value: totals.fiber, goal: state.goals.fiber, color: 'var(--bal-ink2)' },
  ];

  const confirmBatch = () => {
    if (!batchMode || !batchTarget) return;
    dispatch({ type: batchMode === 'copy' ? 'copySelected' : 'moveSelected', toDateId: batchTarget });
    setBatchMode(null);
  };

  return (
    <main className={styles.main}>
      <section aria-label="Diario del día" className={styles.diary}>
        <header className={ui.pageHeader}>
          <div>
            <div className={ui.eyebrow}>{longDate(state.dateId)}</div>
            <h1 className={ui.pageTitle}>{relativeDayTitle(state.dateId, state.todayId)}</h1>
          </div>
          <div className={styles.dateNav}>
            <button type="button" aria-label="Día anterior" className={ui.iconButton} onClick={() => dispatch({ type: 'shiftDate', days: -1 })}>‹</button>
            {pickingDate ? (
              <input
                type="date"
                aria-label="Elegir fecha"
                className={ui.fieldInput}
                value={state.dateId}
                autoFocus
                onChange={(event) => {
                  if (event.target.value) dispatch({ type: 'selectDate', dateId: event.target.value });
                }}
                onBlur={() => setPickingDate(false)}
              />
            ) : (
              <button type="button" className={ui.button} onClick={() => setPickingDate(true)}>Elegir fecha</button>
            )}
            <button type="button" aria-label="Día siguiente" className={ui.iconButton} onClick={() => dispatch({ type: 'shiftDate', days: 1 })}>›</button>
          </div>
        </header>

        <div role="list" aria-label="Semana" className={styles.week}>
          {weekOf(state.dateId).map((dateId) => {
            const variant = dateId === state.dateId ? styles.dayActive : logged.has(dateId) ? styles.dayLogged : styles.dayEmpty;
            return (
              <div role="listitem" key={dateId}>
                <button
                  type="button"
                  aria-label={longDate(dateId)}
                  aria-pressed={dateId === state.dateId}
                  className={`${styles.day} ${variant}`}
                  onClick={() => dispatch({ type: 'selectDate', dateId })}
                >
                  <span className={styles.dayInitial}>{weekdayInitial(dateId)}</span>
                  <span className={`${ui.display} ${styles.dayNumber}`}>{dayNumber(dateId)}</span>
                </button>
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
          <button type="button" className={`${ui.linkButton} ${styles.detailLink}`} aria-expanded={showDetail} onClick={() => setShowDetail((value) => !value)}>
            {showDetail ? 'Ocultar detalle nutricional' : 'Ver detalle nutricional del día →'}
          </button>
          {showDetail && (
            <dl className={styles.detail}>
              {macros.map((macro) => (
                <div key={macro.name}>
                  <dt>{macro.name}</dt>
                  <dd className={ui.num}>{formatAmount(macro.value)} g · {percent(macro.value, macro.goal)}%</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {state.selection.length > 0 && (
          <div className={styles.batchBar} role="toolbar" aria-label="Acciones de selección">
            <span className={styles.batchCount}>
              {state.selection.length} {state.selection.length === 1 ? 'seleccionado' : 'seleccionados'}
            </span>
            {batchMode ? (
              <>
                <label className={styles.batchTarget}>
                  {batchMode === 'copy' ? 'Copiar a' : 'Mover a'}
                  <input type="date" value={batchTarget} onChange={(event) => setBatchTarget(event.target.value)} />
                </label>
                <button type="button" className={styles.batchButton} onClick={() => setBatchMode(null)}>Cancelar</button>
                <button type="button" className={styles.batchPrimary} onClick={confirmBatch}>Confirmar</button>
              </>
            ) : (
              <>
                <button type="button" className={styles.batchButton} onClick={() => setBatchMode('copy')}>Copiar a…</button>
                <button type="button" className={styles.batchButton} onClick={() => setBatchMode('move')}>Mover a…</button>
                <button type="button" className={styles.batchPrimary} onClick={() => dispatch({ type: 'deleteSelected' })}>Eliminar</button>
              </>
            )}
          </div>
        )}

        {groups.length === 0 && (
          <div className={`${ui.card} ${styles.empty}`}>Sin registros este día. Usa el panel Registrar para agregar alimentos.</div>
        )}

        {groups.map((group) => (
          <div key={group.time} className={styles.group}>
            <div className={styles.groupHead}>
              <span className={`${ui.display} ${styles.groupTime}`}>{group.time}</span>
              <span className={`${ui.num} ${ui.eyebrow}`}>{formatInt(group.kcal)} kcal</span>
            </div>
            {group.entries.map((entry) => {
              const food = foodById(state, entry.foodId);
              const name = food?.name ?? 'Alimento eliminado';
              const nutrition = entryNutrition(state, entry);
              return (
                <label key={entry.id} className={styles.row}>
                  <input
                    type="checkbox"
                    aria-label={`Seleccionar ${name}`}
                    className={styles.checkbox}
                    checked={state.selection.includes(entry.id)}
                    onChange={() => dispatch({ type: 'toggleEntry', entryId: entry.id })}
                  />
                  <div className={styles.rowBody}>
                    <div className={styles.rowName}>{name}</div>
                    <div className={`${ui.num} ${ui.eyebrow}`}>
                      {entry.portionLabel} · P {formatInt(nutrition.protein)} · C {formatInt(nutrition.carbs)} · G {formatInt(nutrition.fat)}
                    </div>
                  </div>
                  <span className={`${ui.num} ${styles.rowKcal}`}>{formatInt(nutrition.kcal)}</span>
                </label>
              );
            })}
          </div>
        ))}
      </section>

      <LogPanel state={state} dispatch={dispatch} />
    </main>
  );
}
