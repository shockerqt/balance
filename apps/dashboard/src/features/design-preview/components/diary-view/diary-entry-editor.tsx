import { Button } from '@base-ui/react/button';
import { Dialog } from '@base-ui/react/dialog';
import { Field } from '@base-ui/react/field';
import { Select } from '@base-ui/react/select';
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import type { ViewProps } from '../../types.ts';
import { formatInt } from '../../state/format.ts';
import { nutritionFor, type DiaryEntry, type Food } from '../../state/mock-store.ts';
import ui from '../primitives/primitives.module.css';
import styles from './diary-view.module.css';

interface Props {
  container: RefObject<HTMLElement | null>;
  entry: DiaryEntry;
  food: Food;
  dispatch: ViewProps['dispatch'];
  writeBlocked?: boolean;
  onClose: () => void;
}

const quantityFormat = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3, useGrouping: false });

export function DiaryEntryEditor({ container, entry: currentEntry, food: currentFood, dispatch, writeBlocked, onClose }: Props) {
  const [{ entry, food }] = useState(() => ({ entry: currentEntry, food: currentFood }));
  const quantityField = useRef<HTMLInputElement>(null);
  const portion = entry.portion ?? food.portions.find((option) =>
    option.label === entry.portionLabel && option.grams === entry.grams,
  );
  const [unit, setUnit] = useState(portion ? 'portion' : 'base');
  const originalQuantity = quantityFormat.format(entry.enteredQuantity ?? entry.grams / (portion?.grams ?? 1));
  const [quantity, setQuantity] = useState(originalQuantity);
  const [time, setTime] = useState(entry.time);
  const parsedQuantity = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(quantity.trim())
    ? Number(quantity.trim().replace(',', '.'))
    : NaN;
  const selectedPortion = unit === 'portion' ? portion : undefined;
  const grams = parsedQuantity * (selectedPortion?.grams ?? 1);
  const totals = nutritionFor(food, grams);
  const valid = grams > 0 && Object.values(totals).every(Number.isFinite);
  const currentUnit = selectedPortion?.label ?? food.unit;
  const untouchedQuantity = quantity === originalQuantity
    && unit === (portion ? 'portion' : 'base');

  const changeUnit = (next: string | null) => {
    if (next !== 'portion' && next !== 'base') return;
    if (valid) setQuantity(quantityFormat.format(grams / (next === 'portion' ? portion?.grams ?? 1 : 1)));
    setUnit(next);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || !time || writeBlocked) return;
    const newLabel = selectedPortion
      ? parsedQuantity === 1 ? selectedPortion.label : `${quantityFormat.format(parsedQuantity)} × ${selectedPortion.label}`
      : `${quantityFormat.format(grams)} ${food.unit}`;
    dispatch({
      type: 'editEntry',
      entryId: entry.id,
      expectedRevision: entry.revision,
      grams: untouchedQuantity ? entry.grams : grams,
      time,
      portionLabel: untouchedQuantity ? entry.portionLabel : newLabel,
      portion: selectedPortion,
    }, () => { if (quantityField.current) onClose(); });
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal container={container}>
        <Dialog.Backdrop className={styles.editBackdrop} />
        <Dialog.Popup
          className={styles.editDialog}
          initialFocus={() => {
            quantityField.current?.select();
            return quantityField.current;
          }}
          finalFocus={false}
        >
          <form className={styles.editForm} onSubmit={save}>
            <header className={styles.editHeader}>
              <div>
                <Dialog.Title className={ui.panelTitle}>Editar registro</Dialog.Title>
                <Dialog.Description className={styles.editFood}>{food.name}</Dialog.Description>
              </div>
              <Dialog.Close type="button" className={ui.iconButton} aria-label="Cerrar editor">×</Dialog.Close>
            </header>
            <div className={styles.editFields}>
              <Field.Root className={ui.field}>
                <Field.Label>Cantidad ({currentUnit})</Field.Label>
                <Field.Control
                  ref={quantityField}
                  className={ui.fieldInput}
                  inputMode="decimal"
                  value={quantity}
                  onValueChange={setQuantity}
                  required
                  readOnly={writeBlocked}
                />
              </Field.Root>
              <Field.Root className={ui.field}>
                <Field.Label>Hora</Field.Label>
                <Field.Control className={ui.fieldInput} type="time" value={time} onValueChange={setTime} required readOnly={writeBlocked} />
              </Field.Root>
            </div>
            {portion && (
              <div className={ui.field}>
                <Select.Root
                  items={{ portion: portion.label, base: food.unit }}
                  value={unit}
                  onValueChange={changeUnit}
                  disabled={writeBlocked}
                >
                  <Select.Label>Unidad</Select.Label>
                  <Select.Trigger className={`${ui.fieldInput} ${styles.unitTrigger}`}>
                    <Select.Value />
                    <Select.Icon aria-hidden="true">⌄</Select.Icon>
                  </Select.Trigger>
                  <Select.Portal container={container}>
                    <Select.Positioner className={styles.unitPositioner} alignItemWithTrigger={false} sideOffset={4}>
                      <Select.Popup className={styles.unitPopup}>
                        <Select.List>
                          <Select.Item value="portion" className={styles.unitOption}>
                            <Select.ItemText>{portion.label}</Select.ItemText>
                            <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
                          </Select.Item>
                          <Select.Item value="base" className={styles.unitOption}>
                            <Select.ItemText>{food.unit}</Select.ItemText>
                            <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
                          </Select.Item>
                        </Select.List>
                      </Select.Popup>
                    </Select.Positioner>
                  </Select.Portal>
                </Select.Root>
              </div>
            )}
            <p className={styles.editTotals} aria-live="polite">
              {valid
                ? `${formatInt(totals.kcal)} kcal · P ${formatInt(totals.protein)} g · C ${formatInt(totals.carbs)} g · G ${formatInt(totals.fat)} g`
                : 'Ingresa una cantidad mayor que cero.'}
            </p>
            <footer className={styles.editActions}>
              <Dialog.Close type="button" className={ui.button}>Cancelar</Dialog.Close>
              <Button type="submit" className={ui.buttonPrimary} disabled={!valid || !time || writeBlocked}>Guardar cambios</Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
