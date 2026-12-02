import React, { useMemo, useRef, useState } from 'react';
import { Modal, PanResponder, Pressable, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Icon, Text } from '@/components/ui';
import { displayDateFor } from '@/hooks/use-meal-store';
import { clampQuarterMinutes, formatHour, formatMinutes, parseMinutes, periodLabel, type TrayMode } from '@/lib/diary-clipboard';
import { formatCalories } from '@/lib/nutrition';
import { font, makeStyles } from '@/theme';

const STEPPERS = [
  { label: '−1 h', delta: -60 },
  { label: '−15 m', delta: -15 },
  { label: '+15 m', delta: 15 },
  { label: '+1 h', delta: 60 },
] as const;

export function HourSheet({
  visible,
  mode,
  dateId,
  initialHour,
  summary,
  calories,
  saving = false,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  mode: TrayMode;
  dateId: string;
  initialHour?: string;
  summary: string;
  calories: number;
  saving?: boolean;
  onClose: () => void;
  onConfirm: (hour: string) => void;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [mins, setMins] = useState(() => parseMinutes(initialHour));
  const minsRef = useRef(mins);
  minsRef.current = mins;
  const dragStart = useRef(mins);

  const setBounded = (next: number) => {
    const clamped = clampQuarterMinutes(next);
    minsRef.current = clamped;
    setMins(clamped);
  };

  const ruler = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !saving,
        onMoveShouldSetPanResponder: (_, g) => !saving && Math.abs(g.dx) > 3,
        onPanResponderGrant: () => {
          dragStart.current = minsRef.current;
        },
        onPanResponderMove: (_, g) => {
          /* 120 px = 60 min (30 px = 15 min) */
          setBounded(dragStart.current - g.dx / 2);
        },
      }),
    [saving],
  );

  if (!visible) return null;

  const label = formatMinutes(mins);
  const hourNum = Math.floor(mins / 60);
  const centerHour = Math.round(mins / 60);
  const tickHours = Array.from({ length: 7 }, (_, i) => centerHour - 3 + i).filter((h) => h >= 0 && h <= 23);
  const pxOffset = (centerHour * 60 - mins) * 2;
  const moving = mode === 'move';
  const subtitle = displayDateFor(dateId).replace(', ', ' · ');

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root} testID="hour-sheet-root">
        <Pressable testID="hour-sheet-backdrop" accessible={false} style={styles.backdrop} onPress={onClose} />
        <View pointerEvents="box-none" style={styles.viewport}>
          <View testID="hour-sheet-surface" accessibilityViewIsModal style={[styles.sheet, { paddingBottom: Math.max(22, insets.bottom) }]}>
            <View style={styles.handle} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
            <View style={styles.header}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.title}>{moving ? 'Mover a hora exacta' : 'Pegar a hora exacta'}</Text>
                <Text variant="caption" tone="secondary">{subtitle}</Text>
              </View>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cerrar" style={styles.close} onPress={onClose}>
                <Icon name="x" size={18} tone="primary" />
              </TouchableOpacity>
            </View>

            <View style={styles.hero}>
              <Text style={styles.figure} accessibilityLiveRegion="polite">{label}</Text>
              <View style={styles.pill}>
                <Text variant="caption" tone="secondary" numberOfLines={1}>
                  {periodLabel(hourNum)} · {summary} · {formatCalories(calories)} kcal
                </Text>
              </View>
            </View>

            <View
              {...ruler.panHandlers}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel="Regla deslizable de hora, precisión 15 minutos"
              accessibilityValue={{ min: 0, max: 1425, now: mins, text: label }}
              accessibilityActions={[
                { name: 'increment', label: 'Subir 15 minutos' },
                { name: 'decrement', label: 'Bajar 15 minutos' },
              ]}
              onAccessibilityAction={(event) => {
                if (saving) return;
                setBounded(minsRef.current + (event.nativeEvent.actionName === 'increment' ? 15 : event.nativeEvent.actionName === 'decrement' ? -15 : 0));
              }}
              style={styles.ruler}
            >
              <View testID="hour-ruler-track" pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.track, { transform: [{ translateX: pxOffset }] }]}>
                {tickHours.map((h) => (
                  <View key={h} style={{ position: 'absolute', left: (h - centerHour) * 120, top: 0, width: 120, height: 72 }}>
                    {[0, 15, 30, 45].map((q) => (
                      <View
                        key={q}
                        style={[
                          styles.tick,
                          { left: q * 2 },
                          q === 0 ? styles.major : q === 30 ? styles.half : null,
                        ]}
                      />
                    ))}
                    <Text variant="label" tone="secondary" style={styles.rulerLabel}>{formatHour(h)}</Text>
                  </View>
                ))}
              </View>
              <View testID="hour-ruler-needle" pointerEvents="none" style={styles.needle} />
            </View>

            <View style={styles.steppers}>
              {STEPPERS.map((s) => (
                <TouchableOpacity
                  key={s.label}
                  accessibilityRole="button"
                  accessibilityLabel={s.label}
                  disabled={saving}
                  style={[styles.step, saving && { opacity: 0.45 }]}
                  onPress={() => setBounded(minsRef.current + s.delta)}
                >
                  <Text style={styles.stepText}>{s.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Button
              title={moving ? `Mover a las ${label}` : `Pegar a las ${label}`}
              loading={saving}
              onPress={() => onConfirm(label)}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  root: { flex: 1 },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: t.colors.scrim },
  viewport: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: t.colors.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: t.border.hairline,
    borderTopColor: t.colors.lineStrong,
    paddingTop: 10,
    paddingHorizontal: 20,
    gap: 14,
  },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 999, backgroundColor: t.colors.lineStrong, marginBottom: 2 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontFamily: font.titleSheet, fontSize: 19, lineHeight: 24 },
  close: {
    width: 44, height: 44, borderRadius: 14,
    borderWidth: t.border.hairline, borderColor: t.colors.border, backgroundColor: t.colors.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  hero: { alignItems: 'center', gap: 8, paddingVertical: 4 },
  figure: { fontFamily: font.semibold, fontSize: 48, lineHeight: 51, letterSpacing: -1.44, fontVariant: ['tabular-nums'] },
  pill: { paddingVertical: 5, paddingHorizontal: 12, maxWidth: '100%', borderRadius: 999, backgroundColor: t.colors.track },
  ruler: {
    height: 72, borderRadius: 18, borderWidth: t.border.hairline, borderColor: t.colors.border,
    backgroundColor: t.colors.background, overflow: 'hidden',
  },
  track: { position: 'absolute', left: '50%', top: 0, bottom: 0 },
  tick: { position: 'absolute', top: 0, width: 1, height: 12, backgroundColor: t.colors.lineStrong },
  half: { width: 1.5, height: 20, backgroundColor: t.colors.bar },
  major: { width: 2, height: 28, backgroundColor: t.colors.primary },
  rulerLabel: { position: 'absolute', left: -40, top: 36, width: 80, textAlign: 'center', fontFamily: font.semibold },
  needle: { position: 'absolute', left: '50%', top: 0, width: 2.5, height: 34, borderRadius: 2, backgroundColor: t.colors.primary, transform: [{ translateX: -1.25 }] },
  steppers: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  step: {
    flex: 1, minHeight: 44, borderRadius: 14,
    borderWidth: 1, borderColor: t.colors.lineStrong, backgroundColor: t.colors.background,
    alignItems: 'center', justifyContent: 'center',
  },
  stepText: { fontFamily: font.semibold, fontSize: 14, color: t.colors.text, fontVariant: ['tabular-nums'] },
}));
