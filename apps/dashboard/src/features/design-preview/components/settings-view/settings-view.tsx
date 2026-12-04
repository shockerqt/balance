import { useState, type FormEvent } from 'react';
import type { ViewProps } from '../../types.ts';
import type { Appearance, Goals } from '../../state/mock-store.ts';
import ui from '../primitives/primitives.module.css';
import styles from './settings-view.module.css';

const APPEARANCES: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'Sistema' },
  { value: 'light', label: 'Claro' },
  { value: 'dark', label: 'Oscuro' },
];

const GOAL_FIELDS: { key: keyof Goals; label: string }[] = [
  { key: 'kcal', label: 'Calorías (kcal)' },
  { key: 'protein', label: 'Proteína (g)' },
  { key: 'carbs', label: 'Carbohidratos (g)' },
  { key: 'fat', label: 'Grasa (g)' },
];

export function SettingsView({ state, dispatch }: ViewProps) {
  const [goals, setGoals] = useState<Goals>(state.goals);
  const [notice, setNotice] = useState<string | null>(null);

  const saveGoals = (event: FormEvent) => {
    event.preventDefault();
    dispatch({ type: 'setGoals', goals });
    setNotice('Meta guardada');
  };

  return (
    <main className={styles.main}>
      <h1 className={ui.pageTitle}>Configuración</h1>

      <form className={`${ui.card} ${styles.section}`} onSubmit={saveGoals}>
        <h2 className={ui.sectionTitle}>Meta diaria</h2>
        <div className={styles.goals}>
          {GOAL_FIELDS.map((field) => (
            <label key={field.key} className={ui.field}>
              {field.label}
              <input
                className={ui.fieldInput}
                inputMode="numeric"
                value={goals[field.key] || ''}
                onChange={(event) => {
                  setNotice(null);
                  setGoals({ ...goals, [field.key]: Math.max(0, Math.round(Number(event.target.value) || 0)) });
                }}
              />
            </label>
          ))}
        </div>
        <div className={styles.inline}>
          <button type="submit" className={`${ui.buttonPrimary} ${styles.compact}`}>Guardar meta</button>
          {notice && <span role="status" className={ui.eyebrow}>{notice}</span>}
        </div>
      </form>

      <section className={`${ui.card} ${styles.section}`}>
        <h2 className={ui.sectionTitle}>Modo</h2>
        <div role="group" aria-label="Modo de color" className={ui.segmented}>
          {APPEARANCES.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={state.appearance === option.value}
              className={state.appearance === option.value ? `${ui.segment} ${ui.segmentActive}` : ui.segment}
              onClick={() => dispatch({ type: 'setAppearance', appearance: option.value })}
            >
              {option.label}
            </button>
          ))}
        </div>
        <label className={styles.toggleRow}>
          <span>
            <span className={styles.rowTitle}>Seguimiento de peso</span>
            <span className={ui.eyebrow}>Desactivarlo oculta la sección sin borrar el historial</span>
          </span>
          <input
            type="checkbox"
            className={styles.checkbox}
            checked={state.weightTracking}
            onChange={(event) => dispatch({ type: 'setWeightTracking', enabled: event.target.checked })}
          />
        </label>
      </section>

      <section className={`${ui.card} ${styles.section} ${styles.tight}`}>
        <h2 className={ui.sectionTitle}>Datos</h2>
        <div className={styles.split}>
          <span>
            <span className={styles.rowTitle}>Importar desde MacroFactor</span>
            <span className={ui.eyebrow}>Archivo .xlsx de exportación · disponible al conectar la sincronización</span>
          </span>
          <button type="button" className={`${ui.button} ${ui.buttonGhost}`} disabled>Seleccionar archivo</button>
        </div>
      </section>

      <section className={`${ui.card} ${styles.split}`}>
        <span>
          <span className={styles.rowTitle}>Sesión</span>
          <span className={ui.eyebrow}>Vista previa sin sesión · datos de ejemplo</span>
        </span>
        <button type="button" className={`${ui.button} ${ui.buttonGhost} ${ui.buttonDanger}`} disabled>Cerrar sesión</button>
      </section>
    </main>
  );
}
