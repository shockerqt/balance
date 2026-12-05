import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Button } from '@base-ui/react/button';
import { Input } from '@base-ui/react/input';
import { useState } from 'react';
import { isValidWeightGrams } from '../../../../types/sync-documents.ts';
import type { ViewProps } from '../../types.ts';
import { dayMonth, shortDayMonth } from '../../state/dates.ts';
import { formatDecimal, formatInt } from '../../state/format.ts';
import { latestWeightBefore, summarize, weightOn, type SummaryRange } from '../../state/mock-store.ts';
import ui from '../primitives/primitives.module.css';
import styles from './summary-view.module.css';

const RANGES: SummaryRange[] = [7, 14, 30, 90];
/** Pixel height of the goal line inside the plot, as in Resumen.dc.html. */
const GOAL_PX = 176;
const PLOT_PX = 196;

function signed(value: number): string {
  const text = formatDecimal(Math.abs(value));
  return value < 0 ? `−${text}` : value > 0 ? `+${text}` : text;
}

function WeightStepper({ state, dispatch, writeBlocked }: ViewProps) {
  const saved = weightOn(state, state.todayId);
  const previous = latestWeightBefore(state, state.todayId);
  const lastWeight = saved?.kg ?? previous?.kg;
  const [draft, setDraft] = useState<{ value: string; revision: number; manual: boolean } | null>(null);
  const text = draft?.value ?? (lastWeight === undefined ? '' : formatDecimal(lastWeight));
  const kg = /^(?:\d+(?:[.,]\d)?|[.,]\d)$/.test(text.trim()) ? Number(text.replace(',', '.')) : NaN;
  const valid = isValidWeightGrams(Math.round(kg * 1000));
  const revision = draft?.revision ?? saved?.revision ?? 0;
  const manual = draft?.manual ?? lastWeight === undefined;
  const step = (delta: number) => {
    if (valid) setDraft({ value: formatDecimal(Math.min(500, Math.max(1, kg + delta))), revision, manual });
  };
  const save = () => {
    if (valid) dispatch({ type: 'setWeight', dateId: state.todayId, kg, expectedRevision: revision }, () => setDraft(null));
  };

  return (
    <div className={`${ui.card} ${styles.stepper}`}>
      <h2 className={ui.panelTitle}>Peso de hoy</h2>
      <div className={styles.stepperRow}>
        <Button type="button" aria-label="Restar 0,1 kg" className={styles.stepButton} disabled={writeBlocked || !valid} onClick={() => step(-0.1)}>−</Button>
        <div className={styles.stepperValue}>
          {manual ? (
            <Input
              type="text"
              aria-label="Peso de hoy (kg)"
              className={`${ui.fieldInput} ${styles.weightInput}`}
              inputMode="decimal"
              value={text}
              readOnly={writeBlocked}
              onValueChange={(value) => setDraft({ value, revision, manual: true })}
            />
          ) : <span className={`${ui.display} ${styles.bigNumber}`} aria-live="polite">{text}</span>}
          <div className={ui.eyebrow}>kg</div>
        </div>
        <Button type="button" aria-label="Sumar 0,1 kg" className={styles.stepButton} disabled={writeBlocked || !valid} onClick={() => step(0.1)}>+</Button>
      </div>
      <div className={`${ui.eyebrow} ${styles.center}`}>
        {saved ? `Guardado hoy ${formatDecimal(saved.kg)} kg` : previous ? `Último ${formatDecimal(previous.kg)} kg · ${shortDayMonth(previous.dateId)}` : 'Sin registros previos'}
      </div>
      <Button type="button" className={ui.buttonPrimary} disabled={writeBlocked || !valid} onClick={save}>
        Guardar peso
      </Button>
      {draft && draft.revision !== (saved?.revision ?? 0) && (
        <Button type="button" className={ui.button} onClick={() => setDraft(null)}>Usar el peso sincronizado</Button>
      )}
    </div>
  );
}

export function SummaryView({ state, dispatch, writeBlocked }: ViewProps) {
  const [range, setRange] = useState<SummaryRange>(14);
  const summary = summarize(state, range);
  const { goals } = state;
  const lastIndex = summary.days.length - 1;
  const labelEvery = range <= 14 ? 4 : range === 30 ? 10 : 30;

  const stats = [
    { label: 'Proteína prom.', value: summary.average.protein, goal: goals.protein, dot: ui.dotProtein },
    { label: 'Carbohidratos prom.', value: summary.average.carbs, goal: goals.carbs, dot: ui.dotCarbs },
    { label: 'Grasa prom.', value: summary.average.fat, goal: goals.fat, dot: ui.dotFat },
  ];

  const weights = summary.weights;
  const first = weights[0];
  const last = weights.at(-1);
  const minKg = Math.min(...weights.map((entry) => entry.kg)) - 0.3;
  const maxKg = Math.max(...weights.map((entry) => entry.kg)) + 0.3;
  const dayIndex = (dateId: string) => summary.days.findIndex((day) => day.dateId === dateId);
  const points = weights
    .map((entry) => {
      const x = 10 + (dayIndex(entry.dateId) / Math.max(lastIndex, 1)) * 580;
      const y = 20 + ((maxKg - entry.kg) / Math.max(maxKg - minKg, 0.1)) * 140;
      return { x: Math.round(x), y: Math.round(y) };
    });

  return (
    <main className={styles.main}>
      <header className={ui.pageHeader}>
        <div>
          <div className={ui.eyebrow}>{dayMonth(summary.fromId)} – {dayMonth(summary.toId)}</div>
          <h1 className={ui.pageTitle}>Resumen</h1>
        </div>
        <ToggleGroup
          aria-label="Rango"
          className={ui.segmented}
          value={[String(range)]}
          onValueChange={([value]) => {
            const next = RANGES.find((option) => String(option) === value);
            if (next) setRange(next);
          }}
        >
          {RANGES.map((option) => (
            <Toggle key={option} value={String(option)} className={ui.segment}>{option} días</Toggle>
          ))}
        </ToggleGroup>
      </header>

      <div className={styles.stats}>
        <div className={`${ui.card} ${styles.stat}`}>
          <div className={ui.label}>Promedio por día registrado</div>
          <div className={`${ui.display} ${styles.statValue}`}>{formatInt(summary.average.kcal)} <span className={styles.unit}>kcal</span></div>
          <div className={ui.eyebrow}>Meta {formatInt(goals.kcal)} · {summary.loggedDays} de {range} días registrados</div>
        </div>
        {stats.map((stat) => (
          <div key={stat.label} className={`${ui.card} ${styles.stat}`}>
            <div className={ui.label}><span aria-hidden="true" className={`${ui.dot} ${stat.dot}`} />{stat.label}</div>
            <div className={`${ui.display} ${styles.statValue}`}>{formatInt(stat.value)} <span className={styles.unit}>g</span></div>
            <div className={ui.eyebrow}>{stat.goal > 0 ? `${formatInt((stat.value / stat.goal) * 100)}% de la meta` : 'Sin meta'}</div>
          </div>
        ))}
      </div>

      <div className={`${ui.card} ${styles.chartCard}`}>
        <div className={styles.chartHead}>
          <h2 className={ui.sectionTitle}>Calorías por día</h2>
          <span className={ui.eyebrow}>— — meta {formatInt(goals.kcal)} kcal</span>
        </div>
        <div
          role="img"
          aria-label={`Calorías diarias de los últimos ${range} días frente a la meta de ${goals.kcal}`}
          className={styles.chart}
          style={{ gridTemplateColumns: `repeat(${range}, minmax(0, 1fr))`, gap: range > 30 ? 1 : range > 14 ? 3 : 6 }}
        >
          <div aria-hidden="true" className={styles.goalLine} style={{ bottom: GOAL_PX + 24 }} />
          {summary.days.map((day, index) => {
            const height = day.kcal && goals.kcal > 0 ? Math.min(Math.round((day.kcal / goals.kcal) * GOAL_PX), PLOT_PX) : 8;
            const tone = !day.kcal ? styles.barEmpty : index === lastIndex ? styles.barToday : styles.barPast;
            return (
              <div key={day.dateId} className={styles.column}>
                <div className={`${styles.bar} ${tone}`} style={{ height }} title={`${shortDayMonth(day.dateId)} · ${formatInt(day.kcal)} kcal`} />
                <span className={styles.barLabel}>{index > 0 && index < lastIndex && index % labelEvery === 0 ? shortDayMonth(day.dateId) : ''}</span>
              </div>
            );
          })}
        </div>
        <div className={styles.weightLegend}>
          <span>{shortDayMonth(summary.fromId)}</span><span>{shortDayMonth(summary.toId)}</span>
        </div>
      </div>

      {state.weightTracking && (
        <div className={styles.weightRow}>
          <div className={`${ui.card} ${styles.weightCard}`}>
            <div className={styles.chartHead}>
              <h2 className={ui.sectionTitle}>Peso</h2>
              {first && last && (
                <span className={`${ui.num} ${ui.eyebrow}`}>{first.dateId === last.dateId ? '1 registro' : `${signed(last.kg - first.kg)} kg · ${shortDayMonth(first.dateId)}–${shortDayMonth(last.dateId)}`}</span>
              )}
            </div>
            {weights.length > 0 && first && last ? (
              <>
                <svg
                  role="img"
                  aria-label={`Peso de ${formatDecimal(first.kg)} a ${formatDecimal(last.kg)} kg en ${range} días`}
                  viewBox="0 0 600 180"
                  preserveAspectRatio="none"
                  className={styles.weightChart}
                >
                  {[45, 90, 135].map((y) => (
                    <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="var(--bal-track)" strokeWidth="1" />
                  ))}
                  <polyline
                    points={points.map((point) => `${point.x},${point.y}`).join(' ')}
                    fill="none"
                    stroke="var(--bal-protein)"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                  {points.length > 0 && (
                    <circle cx={points[points.length - 1].x} cy={points[points.length - 1].y} r="5" fill="var(--bal-protein)" />
                  )}
                </svg>
                <div className={styles.weightLegend}>
                  <span>{shortDayMonth(first.dateId)} · {formatDecimal(first.kg)} kg</span>
                  <span>{shortDayMonth(last.dateId)} · {formatDecimal(last.kg)} kg</span>
                </div>
              </>
            ) : (
              <div className={ui.eyebrow}>Sin registros de peso en este rango.</div>
            )}
          </div>
          <WeightStepper key={state.todayId} state={state} dispatch={dispatch} writeBlocked={writeBlocked} />
        </div>
      )}
    </main>
  );
}
