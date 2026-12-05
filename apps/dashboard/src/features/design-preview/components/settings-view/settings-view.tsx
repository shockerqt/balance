import { Field } from '@base-ui/react/field';
import { Switch } from '@base-ui/react/switch';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Input } from '@base-ui/react/input';
import { Button } from '@base-ui/react/button';
import { useState, type FormEvent } from 'react';
import type { DesignStyle, ViewProps } from '../../types.ts';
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
  { key: 'fiber', label: 'Fibra (g)' },
];

interface SettingsProps extends ViewProps {
  designStyle: DesignStyle;
  onDesignStyleChange: (style: DesignStyle) => void;
  onLogout?: () => void;
}

export function SettingsView({ state, dispatch, writeBlocked, designStyle, onDesignStyleChange, onLogout }: SettingsProps) {
  const [draft, setDraft] = useState<Partial<Goals> | null>(null);
  const goals = { ...state.goals, ...draft };
  const [notice, setNotice] = useState<string | null>(null);

  const saveGoals = (event: FormEvent) => {
    event.preventDefault();
    dispatch({ type: 'setGoals', goals }, () => {
      setDraft(null);
      if (!onLogout) setNotice('Meta guardada');
    });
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
              <Input
                className={ui.fieldInput}
                inputMode="numeric"
                readOnly={writeBlocked}
                value={goals[field.key] || ''}
                onChange={(event) => {
                  setNotice(null);
                  setDraft({ ...draft, [field.key]: Math.max(0, Math.round(Number(event.target.value) || 0)) });
                }}
              />
            </label>
          ))}
        </div>
        <div className={styles.inline}>
          <Button type="submit" className={`${ui.buttonPrimary} ${styles.compact}`} disabled={writeBlocked}>Guardar meta</Button>
          {notice && <span role="status" className={ui.eyebrow}>{notice}</span>}
        </div>
      </form>

      <section className={`${ui.card} ${styles.section}`}>
        <h2 className={ui.sectionTitle}>Apariencia</h2>
        <ToggleGroup
          aria-label="Estilo visual"
          className={ui.segmented}
          value={[designStyle]}
          onValueChange={([next]) => {
            if (next) onDesignStyleChange(next);
          }}
        >
          <Toggle value="balance" className={ui.segment}>Balance</Toggle>
          <Toggle value="prototipo" className={ui.segment}>Prototipo</Toggle>
        </ToggleGroup>
        <ToggleGroup
          aria-label="Modo de color"
          className={ui.segmented}
          value={[state.appearance]}
          onValueChange={([appearance]) => {
            if (appearance) dispatch({ type: 'setAppearance', appearance });
          }}
        >
          {APPEARANCES.map((option) => (
            <Toggle key={option.value} value={option.value} className={ui.segment}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
        <Field.Root className={styles.toggleRow}>
          <div>
            <Field.Label className={styles.rowTitle}>Seguimiento de peso</Field.Label>
            <Field.Description className={ui.eyebrow}>Desactivarlo oculta la sección sin borrar el historial</Field.Description>
          </div>
          <Switch.Root
            className={styles.weightSwitch}
            checked={state.weightTracking}
            disabled={writeBlocked}
            onCheckedChange={(enabled) => dispatch({ type: 'setWeightTracking', enabled })}
          >
            <Switch.Thumb className={styles.switchThumb} />
          </Switch.Root>
        </Field.Root>
        {onLogout && (
          <Field.Root className={styles.toggleRow}>
            <div>
              <Field.Label className={styles.rowTitle}>Macros por alimento en el Diario</Field.Label>
              <Field.Description className={ui.eyebrow}>Comparte este ajuste con Balance Mobile</Field.Description>
            </div>
            <Switch.Root
              className={styles.weightSwitch}
              checked={state.diaryMacros === true}
              disabled={writeBlocked}
              onCheckedChange={(enabled) => dispatch({ type: 'setDiaryMacros', enabled })}
            >
              <Switch.Thumb className={styles.switchThumb} />
            </Switch.Root>
          </Field.Root>
        )}
      </section>

      <section className={`${ui.card} ${styles.split}`}>
        <span>
          <span className={styles.rowTitle}>Sesión</span>
          {!onLogout && <span className={ui.eyebrow}>Vista previa sin sesión · datos de ejemplo</span>}
        </span>
        <Button type="button" className={`${ui.button} ${ui.buttonGhost} ${ui.buttonDanger}`} disabled={!onLogout} onClick={onLogout}>Cerrar sesión</Button>
      </section>
    </main>
  );
}
