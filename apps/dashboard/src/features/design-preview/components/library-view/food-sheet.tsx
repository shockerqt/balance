import { Button } from '@base-ui/react/button';
import { Dialog } from '@base-ui/react/dialog';
import { Field } from '@base-ui/react/field';
import { useState, type FormEvent, type RefObject } from 'react';
import type { Food, NewFood, Portion } from '../../state/mock-store.ts';
import { formatAmount } from '../../state/format.ts';
import type { ViewProps } from '../../types.ts';
import ui from '../primitives/primitives.module.css';
import styles from './library-view.module.css';

type Nutrient = 'kcal' | 'protein' | 'carbs' | 'fat' | 'fiber';
type Draft = { name: string; baseLabel: string } & Record<Nutrient, string>;

const NUTRIENTS: { key: Nutrient; label: string; unit: string; dot?: string }[] = [
  { key: 'kcal', label: 'Energía', unit: 'kcal' },
  { key: 'protein', label: 'Proteína', unit: 'g', dot: ui.dotProtein },
  { key: 'carbs', label: 'Carbohidratos', unit: 'g', dot: ui.dotCarbs },
  { key: 'fat', label: 'Grasa', unit: 'g', dot: ui.dotFat },
  { key: 'fiber', label: 'Fibra', unit: 'g' },
];

function toDraft(food?: Food): Draft {
  const inputValue = (value: number | undefined) => value === undefined ? '' : String(value).replace('.', ',');
  return {
    name: food?.name ?? '',
    baseLabel: food?.baseLabel ?? '100 g',
    kcal: inputValue(food?.kcal),
    protein: inputValue(food?.protein),
    carbs: inputValue(food?.carbs),
    fat: inputValue(food?.fat),
    fiber: inputValue(food?.fiber),
  };
}

function parseNumber(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) && value >= 0 ? value : null;
}

interface Props {
  container: RefObject<HTMLElement | null>;
  food?: Food;
  dispatch: ViewProps['dispatch'];
  onClose: () => void;
  onComplete: (message: string) => void;
}

export function FoodSheet({ container, food, dispatch, onClose, onComplete }: Props) {
  const [draft, setDraft] = useState(() => toDraft(food));
  const [portions, setPortions] = useState<Portion[]>(() => food?.portions ?? []);
  const [addingPortion, setAddingPortion] = useState(false);
  const [portionLabel, setPortionLabel] = useState('');
  const [portionAmount, setPortionAmount] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const unit = food?.unit ?? 'g';
  const baseGrams = food?.baseGrams ?? 100;
  const amount = parseNumber(portionAmount);
  const portionName = portionLabel.trim();
  const canAddPortion = Boolean(portionName && amount && !portions.some((portion) => portion.label === portionName));
  const canSave = !addingPortion && !confirmDelete && Boolean(draft.name.trim() && draft.baseLabel.trim())
    && NUTRIENTS.every(({ key }) => parseNumber(draft[key]) !== null);

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    const values: NewFood = {
      name: draft.name.trim(),
      baseLabel: draft.baseLabel.trim(),
      baseGrams,
      unit,
      kcal: parseNumber(draft.kcal) ?? 0,
      protein: parseNumber(draft.protein) ?? 0,
      carbs: parseNumber(draft.carbs) ?? 0,
      fat: parseNumber(draft.fat) ?? 0,
      fiber: parseNumber(draft.fiber) ?? 0,
      portions,
    };

    if (food) dispatch({ type: 'updateFood', foodId: food.id, patch: values });
    else dispatch({ type: 'createFood', food: values, stage: false });
    onComplete(food ? 'Cambios guardados.' : 'Alimento creado.');
  };

  const closePortion = () => {
    setAddingPortion(false);
    setPortionLabel('');
    setPortionAmount('');
  };

  const addPortion = () => {
    if (!canAddPortion || amount === null) return;
    setPortions([...portions, { label: portionName, grams: amount }]);
    closePortion();
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal container={container}>
        <Dialog.Backdrop className={styles.backdrop} />
        <Dialog.Popup className={styles.sheet} finalFocus={false}>
          <header className={styles.sheetHeader}>
            <div className={styles.sheetHeading}>
              <Dialog.Title className={styles.sheetTitle}>{food?.name ?? 'Crear alimento'}</Dialog.Title>
              <Dialog.Description className={styles.sheetDescription}>
                {food ? `${formatAmount(food.kcal)} kcal por ${food.baseLabel}` : 'Agrega un alimento a tu biblioteca.'}
              </Dialog.Description>
            </div>
            <Dialog.Close type="button" className={styles.close} aria-label="Cerrar ficha">×</Dialog.Close>
          </header>

          <form className={styles.form} onSubmit={save}>
            <div className={styles.sheetBody}>
              <div className={styles.identityFields}>
                <Field.Root className={ui.field}>
                  <Field.Label>Nombre</Field.Label>
                  <Field.Control className={ui.fieldInput} value={draft.name} required
                    onValueChange={(name) => setDraft({ ...draft, name })} />
                </Field.Root>
                <Field.Root className={ui.field}>
                  <Field.Label>Etiqueta de porción base</Field.Label>
                  <Field.Control className={ui.fieldInput} value={draft.baseLabel} required
                    onValueChange={(baseLabel) => setDraft({ ...draft, baseLabel })} />
                </Field.Root>
              </div>

              <section className={styles.section} aria-labelledby="library-nutrition-title">
                <header className={styles.sectionHeader}>
                  <h3 id="library-nutrition-title">Nutrición</h3>
                  <span>Por {formatAmount(baseGrams)} {unit}</span>
                </header>
                <div className={styles.nutrientGrid}>
                  {NUTRIENTS.map((nutrient) => (
                    <Field.Root key={nutrient.key} className={ui.field}>
                      <Field.Label>
                        {nutrient.dot && <span aria-hidden="true" className={`${ui.dot} ${nutrient.dot}`} />}
                        {nutrient.label}
                      </Field.Label>
                      <div className={styles.inputWithUnit}>
                        <Field.Control className={ui.fieldInput} inputMode="decimal" value={draft[nutrient.key]}
                          onValueChange={(value) => setDraft({ ...draft, [nutrient.key]: value })} />
                        <span aria-hidden="true">{nutrient.unit}</span>
                      </div>
                    </Field.Root>
                  ))}
                </div>
              </section>

              <section className={styles.section} aria-labelledby="library-portions-title">
                <header className={styles.sectionHeader}>
                  <h3 id="library-portions-title">Porciones guardadas</h3>
                  {!addingPortion && (
                    <Button type="button" className={styles.textButton} onClick={() => setAddingPortion(true)}>Añadir porción</Button>
                  )}
                </header>
                {portions.length > 0 && (
                  <ul className={styles.portions}>
                    {portions.map((portion) => (
                      <li key={portion.label} className={styles.portion}>
                        <span>{portion.label} <small>{formatAmount(portion.grams)} {unit}</small></span>
                        <Button
                          type="button"
                          aria-label={`Quitar porción ${portion.label}`}
                          className={styles.portionRemove}
                          onClick={() => setPortions(portions.filter((item) => item.label !== portion.label))}
                        >×</Button>
                      </li>
                    ))}
                  </ul>
                )}
                {addingPortion && (
                  <div className={styles.portionForm}>
                    <Field.Root className={ui.field}>
                      <Field.Label>Nombre de la porción</Field.Label>
                      <Field.Control className={ui.fieldInput} placeholder="1 taza" value={portionLabel} onValueChange={setPortionLabel} />
                    </Field.Root>
                    <Field.Root className={ui.field}>
                      <Field.Label>Cantidad ({unit})</Field.Label>
                      <Field.Control className={ui.fieldInput} inputMode="decimal" value={portionAmount} onValueChange={setPortionAmount} />
                    </Field.Root>
                    <div className={styles.portionActions}>
                      <Button type="button" className={ui.button} onClick={closePortion}>Cancelar porción</Button>
                      <Button type="button" className={styles.textButton} disabled={!canAddPortion} onClick={addPortion}>Añadir</Button>
                    </div>
                  </div>
                )}
              </section>

              {food && (
                confirmDelete ? (
                  <section className={styles.deleteConfirm} aria-label="Confirmar eliminación">
                    <strong>¿Eliminar este alimento?</strong>
                    <p>Los registros del Diario quedan sin el alimento asociado.</p>
                    <Button type="button" className={styles.textButton} onClick={() => setConfirmDelete(false)}>Conservar</Button>
                    <Button type="button" className={styles.dangerAction} onClick={() => {
                      dispatch({ type: 'deleteFood', foodId: food.id });
                      onComplete('Alimento eliminado.');
                    }}>Eliminar</Button>
                  </section>
                ) : (
                  <Button type="button" className={styles.dangerAction} onClick={() => setConfirmDelete(true)}>Eliminar alimento</Button>
                )
              )}
            </div>
            <footer className={styles.footer}>
              <Dialog.Close type="button" className={ui.button}>Cancelar</Dialog.Close>
              <Button type="submit" className={ui.buttonPrimary} disabled={!canSave}>{food ? 'Guardar cambios' : 'Crear alimento'}</Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
