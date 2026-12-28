import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, ScrollView, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { useIsFocused } from 'expo-router/react-navigation';
import Animated, { useAnimatedStyle, useAnimatedReaction, useDerivedValue, runOnJS, type SharedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { Card, Icon, Text } from '@/components/ui';
import { useMealActions, useMealDay, useMealHydrated, useMealStore, type LoggedFoodItem } from '@/hooks/use-meal-store';
import { usePreferencesStore } from '@/hooks/use-preferences-store';
import { logsDateStore, useLogsDateRevision, useLogsSelectedDate } from '@/hooks/use-logs-date';
import { chileTimeString, currentTimeString, dateIdToEpochDay, todayId } from '@/lib/dates';
import {
  buildDiaryTray,
  carrySelectionOnNavigate,
  formatHour,
  PASTE_COOLDOWN_MS,
  prepareSelectionMove,
  QUICK_HOURS,
  shouldRestoreSelectionOnReturn,
  trayOriginHours,
  trayPrimaryCtaLabel,
  traySummaryLabel,
  trayTotalCalories,
  type DiaryTray,
  type TrayEntrySummary,
  type TrayMode,
} from '@/lib/diary-clipboard';
import { formatCalories } from '@/lib/nutrition';
import { font, makeStyles, useTheme } from '@/theme';
import { DateStripHeader } from './date-strip-header';
import { COMPACT_SUMMARY_HEIGHT, StickyMacroHeader } from './sticky-macro-header';
import { NativeDayWindow } from './native-day-window';
import { MealGroupFeed, SUMMARY_HEIGHT, type MealGroupFeedHandle } from './meal-group-feed';
import { HourSheet } from './hour-sheet';
import { prepareSelectionCopy, selectionCopyPlanIsCurrent, type SelectionCopyPlan } from './native/copy-selection-contract';

type ActiveSelection = { date: string; ids: ReadonlySet<string> };
const CURRENT_HOUR = 'now';
/** Posición de scroll de cada día, solo en memoria. Sobrevive a que su página se desmonte. */
type DayScrollMemory = { offsets: Map<string, number>; toTop: Map<string, () => void> };

export function ReactNativeDiary({
  today = todayId(),
  active: tabActive = true,
  onSelectionBar,
}: {
  today?: string;
  active?: boolean;
  onSelectionBar?: (bar: React.ReactNode) => void;
}) {
  const routeFocused = useIsFocused();
  const active = routeFocused && tabActive;
  const [date, setDate] = useLogsSelectedDate();
  const revision = useLogsDateRevision();
  const preference = usePreferencesStore();
  const targetCalories = preference.dailyCalorieTarget ?? 2200;
  const showMacros = preference.diaryMacrosEnabled === true;

  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [tray, setTray] = useState<DiaryTray | null>(null);
  const [hourSheetOpen, setHourSheetOpen] = useState(false);

  const dayFoodsRef = useRef<Map<string, LoggedFoodItem[]>>(new Map());
  const trayRef = useRef(tray);
  trayRef.current = tray;
  const droppingTray = useRef<DiaryTray | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const [scrollMemory] = useState<DayScrollMemory>(() => ({ offsets: new Map(), toTop: new Map() }));
  const scrollToTop = useCallback(() => scrollMemory.toTop.get(logsDateStore.get())?.(), [scrollMemory]);
  const position = useSharedValue(dateIdToEpochDay(date));
  const interaction = useSharedValue(0);

  const registerDayFoods = useCallback((day: string, foods: LoggedFoodItem[]) => {
    dayFoodsRef.current.set(day, foods);
  }, []);

  const trayOpsRef = useRef<TrayOperations | null>(null);
  const [traySaving, setTraySaving] = useState(false);

  const entriesFor = useCallback((day: string, ids: string[]): TrayEntrySummary[] => {
    const foods = dayFoodsRef.current.get(day) ?? [];
    const byId = new Map(foods.map((food) => [food.id, food]));
    return ids.flatMap((id) => {
      const food = byId.get(id);
      if (!food) return [];
      const hour = food.time || '12:00';
      return [{ id: food.id, name: food.name, calories: food.calories ?? 0, hour }];
    });
  }, []);

  // Carry-on-navigate: leaving source day while selecting carries items into an implicit copy tray;
  // returning to source day before dropping restores selection checkboxes.
  useLayoutEffect(() => {
    const sel = selectionRef.current;
    const currentTray = trayRef.current;
    if (sel && sel.date !== date && sel.ids.size > 0) {
      const ids = Array.from(sel.ids);
      const revisions = trayOpsRef.current?.revisionsOf(ids) ?? {};
      const entries = entriesFor(sel.date, ids);
      const carried = carrySelectionOnNavigate(sel.date, date, ids, revisions, entries);
      setSelection(null);
      if (carried) setTray(carried);
    } else if (currentTray && droppingTray.current?.ids !== currentTray.ids && shouldRestoreSelectionOnReturn(currentTray, date)) {
      setSelection({ date, ids: new Set(currentTray.ids) });
      setTray(null);
      setHourSheetOpen(false);
    }
  }, [date, entriesFor]);

  const settle = useCallback((target: string, expected: number) => {
    if (logsDateStore.getRevision() !== expected) return;
    logsDateStore.set(target);
    return logsDateStore.getRevision();
  }, []);

  const clearSelection = useCallback(() => setSelection(null), []);
  const closeTray = useCallback(() => {
    trayRef.current = null;
    setTray(null);
    setHourSheetOpen(false);
  }, []);

  const startFromFood = useCallback((day: string, food: LoggedFoodItem) => {
    if (logsDateStore.get() !== day) return;
    closeTray();
    setSelection({ date: day, ids: new Set([food.id]) });
  }, [closeTray]);

  const startFromGroup = useCallback((day: string, ids: string[]) => {
    if (logsDateStore.get() !== day || ids.length === 0) return;
    closeTray();
    setSelection({ date: day, ids: new Set(ids) });
  }, [closeTray]);

  const toggleFood = useCallback((day: string, id: string) => {
    setSelection((prev) => {
      if (!prev || prev.date !== day) return prev;
      const next = new Set(prev.ids);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next.size ? { date: day, ids: next } : null;
    });
  }, []);

  const toggleGroup = useCallback((day: string, ids: string[]) => {
    setSelection((prev) => {
      if (!prev || prev.date !== day) return prev;
      const next = new Set(prev.ids);
      const allSelected = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next.size ? { date: day, ids: next } : null;
    });
  }, []);

  const enterExplicitTray = useCallback(
    (mode: TrayMode) => {
      const sel = selectionRef.current;
      if (!sel || sel.date !== logsDateStore.get() || sel.ids.size === 0) return;
      const ids = Array.from(sel.ids);
      const revisions = trayOpsRef.current?.revisionsOf(ids) ?? {};
      const entries = entriesFor(sel.date, ids);
      const next = buildDiaryTray(mode, sel.date, ids, revisions, entries, true);
      if (!next) return;
      setTray(next);
      setSelection(null);
    },
    [entriesFor],
  );

  const dropTrayAt = useCallback(
    async (targetHour?: string) => {
      const currentTray = trayRef.current;
      const ops = trayOpsRef.current;
      if (!currentTray || !ops || droppingTray.current) return;
      droppingTray.current = currentTray;
      try {
        const save = currentTray.mode === 'move' ? ops.move : ops.copy;
        const ok = await save(currentTray, logsDateStore.get(), targetHour);
        if (ok && trayRef.current?.ids === currentTray.ids) closeTray();
      } finally {
        droppingTray.current = null;
      }
    },
    [closeTray],
  );

  const openCustomHour = useCallback(() => {
    if (trayRef.current) setHourSheetOpen(true);
  }, []);

  const { deleteMultipleFoods } = useMealActions();
  const removeSelected = useCallback(() => {
    const sel = selectionRef.current;
    if (!sel || sel.date !== logsDateStore.get() || sel.ids.size === 0) return;
    const targetDay = sel.date;
    const ids = Array.from(sel.ids);
    const expectedRevision = logsDateStore.getRevision();
    const sources = ids.map((id) => (dayFoodsRef.current.get(targetDay) ?? []).find((food) => food.id === id));
    Alert.alert('Eliminar registros', `¿Eliminar ${ids.length} registros de este día?`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Eliminar',
        style: 'destructive',
        onPress: () => {
          const currentFoods = dayFoodsRef.current.get(targetDay) ?? [];
          if (
            logsDateStore.get() === targetDay &&
            logsDateStore.getRevision() === expectedRevision &&
            ids.every((id, i) => sources[i] && currentFoods.find((food) => food.id === id) === sources[i])
          ) {
            deleteMultipleFoods(targetDay, ids);
            setSelection(null);
          }
        },
      },
    ]);
  }, [deleteMultipleFoods]);

  const isSelectingCurrentDay = Boolean(selection && selection.date === date);
  const selectedIdsForDay = useCallback(
    (day: string): ReadonlySet<string> | undefined => (selection && selection.date === day ? selection.ids : undefined),
    [selection],
  );

  const renderDay = useCallback(
    (day: string) => (
      <DiaryDay
        date={day}
        today={today}
        targetCalories={targetCalories}
        showMacros={showMacros}
        isSelectionMode={Boolean(selection && selection.date === day)}
        selectedIds={selectedIdsForDay(day)}
        tray={tray}
        onFoodsChange={registerDayFoods}
        onStartFromFood={startFromFood}
        onStartFromGroup={startFromGroup}
        onToggleFood={toggleFood}
        onToggleGroup={toggleGroup}
        onClearSelection={clearSelection}
        onDropAtHour={dropTrayAt}
        onCustomHour={openCustomHour}
        scrollMemory={scrollMemory}
      />
    ),
    [
      today,
      targetCalories,
      showMacros,
      selection,
      selectedIdsForDay,
      tray,
      registerDayFoods,
      startFromFood,
      startFromGroup,
      toggleFood,
      toggleGroup,
      clearSelection,
      dropTrayAt,
      openCustomHour,
      scrollMemory,
    ],
  );

  const selectedEntries = useMemo(
    () => (selection && selection.date === date ? entriesFor(date, Array.from(selection.ids)) : []),
    [selection, date, entriesFor],
  );
  const selectedCalories = useMemo(() => trayTotalCalories(selectedEntries), [selectedEntries]);
  const trayHours = useMemo(() => (tray ? trayOriginHours(tray.entries) : []), [tray]);
  const trayCalories = useMemo(() => (tray ? trayTotalCalories(tray.entries) : 0), [tray]);

  const selectionBarNode = useMemo(
    () =>
      isSelectingCurrentDay && selection ? (
        <SelectionBar
          inDock={Boolean(onSelectionBar)}
          count={selection.ids.size}
          calories={selectedCalories}
          onClose={clearSelection}
          onCopy={() => enterExplicitTray('copy')}
          onMove={() => enterExplicitTray('move')}
          onDelete={removeSelected}
        />
      ) : null,
    [isSelectingCurrentDay, selection, onSelectionBar, selectedCalories, clearSelection, enterExplicitTray, removeSelected],
  );

  useLayoutEffect(() => {
    if (!onSelectionBar) return;
    onSelectionBar(selectionBarNode);
  }, [onSelectionBar, selectionBarNode]);

  useEffect(
    () => () => {
      onSelectionBar?.(null);
    },
    [onSelectionBar],
  );

  return (
    <View style={{ flex: 1 }}>
      <DateStripHeader
        selectedDateId={date}
        onSelectDate={setDate}
        onShiftDate={logsDateStore.shift}
        onPressToday={scrollToTop}
        pagerPosition={position}
        pagerInteraction={interaction}
        active={active}
      />
      <NativeDayWindow
        dateId={date}
        revision={revision}
        readRevision={logsDateStore.getRevision}
        active={active}
        scrollEnabled={true}
        position={position}
        interaction={interaction}
        onSettle={settle}
        renderDay={renderDay}
      />
      {selection || tray ? <TrayOperationsBridge opsRef={trayOpsRef} onSavingChange={setTraySaving} /> : null}
      {!onSelectionBar ? selectionBarNode : null}
      {tray && !isSelectingCurrentDay ? (
        <ClipboardTray
          tray={tray}
          currentDate={date}
          calories={trayCalories}
          saving={traySaving}
          onClose={closeTray}
          onNow={() => void dropTrayAt(CURRENT_HOUR)}
          onModeChange={(mode) => setTray((prev) => (prev ? { ...prev, mode } : null))}
          onPrimary={() => {
            if (date === tray.sourceDate) {
              setHourSheetOpen(true);
            } else {
              void dropTrayAt(trayHours.length === 1 ? trayHours[0] : undefined);
            }
          }}
        />
      ) : null}
      {hourSheetOpen && tray ? (
        <HourSheet
          visible={hourSheetOpen}
          mode={tray.mode}
          dateId={date}
          initialHour={trayHours[0]}
          summary={traySummaryLabel(tray.entries)}
          calories={trayCalories}
          saving={traySaving}
          onClose={() => setHourSheetOpen(false)}
          onConfirm={(hour) => {
            void dropTrayAt(hour);
          }}
        />
      ) : null}
    </View>
  );
}

const DiaryDay = React.memo(function DiaryDay({
  date,
  today,
  targetCalories,
  showMacros,
  isSelectionMode,
  selectedIds,
  tray,
  onFoodsChange,
  onStartFromFood,
  onStartFromGroup,
  onToggleFood,
  onToggleGroup,
  onClearSelection,
  onDropAtHour,
  onCustomHour,
  scrollMemory,
}: {
  date: string;
  today: string;
  targetCalories: number;
  showMacros: boolean;
  isSelectionMode: boolean;
  selectedIds?: ReadonlySet<string>;
  tray: DiaryTray | null;
  onFoodsChange: (date: string, foods: LoggedFoodItem[]) => void;
  onStartFromFood: (date: string, food: LoggedFoodItem) => void;
  onStartFromGroup: (date: string, ids: string[]) => void;
  onToggleFood: (date: string, id: string) => void;
  onToggleGroup: (date: string, ids: string[]) => void;
  onClearSelection: () => void;
  onDropAtHour: (hour: string) => void;
  onCustomHour: () => void;
  scrollMemory: DayScrollMemory;
}) {
  const styles = useStyles();
  const router = useRouter();
  const scrollOffset = useSharedValue(0);
  const maxOffset = useSharedValue(0);
  const summaryHeight = useSharedValue(SUMMARY_HEIGHT);

  const log = useMealDay(date);
  const hydrated = useMealHydrated();
  useLayoutEffect(() => {
    onFoodsChange(date, log.foods);
  }, [date, log.foods, onFoodsChange]);

  const feed = useRef<MealGroupFeedHandle>(null);
  const focused = useRef(false);

  const live = () => focused.current && logsDateStore.get() === date;
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );
  useEffect(() => {
    const scrollToTop = () => feed.current?.scrollToTop();
    scrollMemory.toTop.set(date, scrollToTop);
    return () => {
      if (scrollMemory.toTop.get(date) === scrollToTop) scrollMemory.toTop.delete(date);
    };
  }, [date, scrollMemory]);
  useEffect(
    () =>
      logsDateStore.subscribe(() => {
        if (logsDateStore.get() === date) feed.current?.settleScroll();
      }),
    [date],
  );
  // Al cambiar de cuenta el almacén deja de estar hidratado: esas posiciones ya no valen.
  useEffect(() => {
    if (!hydrated) scrollMemory.offsets.clear();
  }, [hydrated, scrollMemory]);
  const rememberOffset = useCallback(
    (offset: number) => {
      if (offset > 0) scrollMemory.offsets.set(date, offset);
      else scrollMemory.offsets.delete(date);
    },
    [date, scrollMemory],
  );
  const isCurrentDay = useCallback(() => logsDateStore.get() === date, [date]);
  useEffect(() => {
    if (isSelectionMode && selectedIds && Array.from(selectedIds).some((id) => !log.foods.some((food) => food.id === id))) {
      onClearSelection();
    }
  }, [isSelectionMode, selectedIds, log.foods, onClearSelection]);

  const openSearch = (time = currentTimeString()) => {
    if (live() && !isSelectionMode) router.push({ pathname: '/food-search', params: { dateId: date, time } });
  };
  const openEdit = (food: LoggedFoodItem) => {
    if (live() && !isSelectionMode && log.foods.some((f) => f.id === food.id)) {
      router.push({ pathname: '/food-edit', params: { dateId: date, foodId: food.id } });
    }
  };

  const openNutrition = useCallback(() => {
    if (focused.current && logsDateStore.get() === date && !isSelectionMode) {
      router.push({ pathname: '/day-nutrition', params: { dateId: date } });
    }
  }, [date, isSelectionMode, router]);
  const summary = useMemo(
    () => (
      <View
        style={styles.summary}
        onLayout={(event) => {
          summaryHeight.value = event.nativeEvent.layout.height;
        }}
      >
        <StickyMacroHeader {...log} targetCalories={targetCalories} foods={log.foods} onPress={openNutrition} />
      </View>
    ),
    [log, targetCalories, openNutrition, summaryHeight, styles],
  );

  const isTraySourceDate = Boolean(tray && tray.sourceDate === date);
  const trayHours = useMemo(() => (tray ? trayOriginHours(tray.entries) : []), [tray]);
  const singleOriginHour = trayHours.length === 1 ? trayHours[0] : null;
  const copiedFoodIds = useMemo(
    () => (tray && tray.mode === 'copy' && isTraySourceDate ? new Set(tray.ids) : undefined),
    [tray, isTraySourceDate],
  );
  const movingFoodIds = useMemo(
    () => (tray && tray.mode === 'move' && isTraySourceDate ? new Set(tray.ids) : undefined),
    [tray, isTraySourceDate],
  );

  const future = date > today;
  const empty = useMemo(() => {
    if (tray && !isSelectionMode) {
      const moving = tray.mode === 'move';
      return (
        <Card padding="none" style={styles.emptyDrop} testID="empty-day-quick-hours">
          <View style={styles.emptyDropHead}>
            <Text style={styles.emptyDropTitle}>{moving ? 'Elige una hora para mover' : 'Elige una hora para pegar'}</Text>
            <Text tone="secondary" style={{ fontSize: 13 }}>
              {future ? 'Este día aún está vacío.' : 'Sin registros este día.'}
            </Text>
          </View>
          <View style={styles.quickGrid}>
            {[0, 4, 8, 12].map((start) => (
              <View key={start} style={styles.quickGridRow}>
                {QUICK_HOURS.slice(start, start + 4).map((h) => {
                  const label = formatHour(h);
                  const isOrigin = singleOriginHour === label;
                  return (
                    <TouchableOpacity
                      key={h}
                      accessibilityRole="button"
                      accessibilityLabel={`${moving ? 'Mover' : 'Pegar'} a las ${label}`}
                      style={[styles.quickGridCell, isOrigin && styles.quickGridOrigin]}
                      onPress={() => onDropAtHour(label)}
                    >
                      <Text style={styles.quickGridText}>{label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Hora exacta…"
            style={styles.emptyGhostBtn}
            onPress={onCustomHour}
          >
            <Icon name="clock" size={14} tone="secondary" />
            <Text style={styles.emptyGhostText}>Hora exacta…</Text>
          </TouchableOpacity>
        </Card>
      );
    }
    return (
      <Card padding="none" style={{ marginHorizontal: 20, marginTop: 14, paddingVertical: 28, paddingHorizontal: 18, alignItems: 'center', gap: 8 }}>
        <Text variant="heading">{future ? 'Este día todavía no llega' : 'Sin registros este día'}</Text>
        <Text tone="secondary" style={{ fontSize: 14, textAlign: 'center' }}>
          {future ? 'Puedes planificar comidas con el botón +.' : 'Agrega lo que comiste con el botón +.'}
        </Text>
      </Card>
    );
  }, [tray, isSelectionMode, future, singleOriginHour, onDropAtHour, onCustomHour, styles]);

  if (!hydrated) {
    return (
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Cargando registros del día"
        accessibilityState={{ busy: true }}
        style={{ flex: 1, paddingTop: 8, paddingHorizontal: 20, gap: 14 }}
      >
        <Card padding="md" style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <Card raised padding="none" bordered={false} radius="sm" style={{ width: 96, height: 28 }} />
            <Card raised padding="none" bordered={false} radius="sm" style={{ width: 72, height: 20 }} />
          </View>
          <Card raised padding="none" bordered={false} radius="pill" style={{ height: 10, width: '100%' }} />
          <View style={{ flexDirection: 'row', gap: 14 }}>
            <Card raised padding="none" bordered={false} radius="sm" style={{ flex: 1, height: 34 }} />
            <Card raised padding="none" bordered={false} radius="sm" style={{ flex: 1, height: 34 }} />
            <Card raised padding="none" bordered={false} radius="sm" style={{ flex: 1, height: 34 }} />
          </View>
        </Card>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <MealGroupFeed
        summary={summary}
        scrollOffset={scrollOffset}
        maxOffset={maxOffset}
        initialOffset={scrollMemory.offsets.get(date)}
        onOffsetChange={rememberOffset}
        isCurrentDay={isCurrentDay}
        showMacros={showMacros}
        ref={feed}
        foods={log.foods}
        empty={empty}
        onSelectFood={openEdit}
        onAddAtHour={openSearch}
        isSelectionMode={isSelectionMode}
        selectedFoodIds={selectedIds}
        onLongPressFood={(food) => {
          if (live()) onStartFromFood(date, food);
        }}
        onLongPressGroup={(ids) => {
          if (live()) onStartFromGroup(date, ids);
        }}
        onToggleSelectFood={(id) => {
          if (live()) onToggleFood(date, id);
        }}
        onToggleSelectGroup={(ids) => {
          if (live()) onToggleGroup(date, ids);
        }}
        trayMode={tray?.mode ?? null}
        copiedFoodIds={copiedFoodIds}
        movingFoodIds={movingFoodIds}
        singleOriginHour={singleOriginHour}
        isTraySourceDate={isTraySourceDate}
        onDropAtHour={onDropAtHour}
        onCustomHour={onCustomHour}
      />
      <SummaryBar
        foods={log.foods}
        targetCalories={targetCalories}
        onPress={openNutrition}
        scrollOffset={scrollOffset}
        maxOffset={maxOffset}
        summaryHeight={summaryHeight}
      />
    </View>
  );
});

/* Barra superpuesta que reemplaza al resumen cuando la lista ya lo ocultó.
   No ocupa espacio en la lista. Su estado vive aquí para que cruzar el umbral
   no vuelva a renderizar el día. */
const SummaryBar = React.memo(function SummaryBar({
  foods,
  targetCalories,
  onPress,
  scrollOffset,
  maxOffset,
  summaryHeight,
}: {
  foods: LoggedFoodItem[];
  targetCalories: number;
  onPress: () => void;
  scrollOffset: SharedValue<number>;
  maxOffset: SharedValue<number>;
  summaryHeight: SharedValue<number>;
}) {
  const styles = useStyles();
  const [shown, setShown] = useState(false);
  // Legend puede informar una posición que el contenido actual ya no alcanza.
  const covered = useDerivedValue(
    () => Math.min(scrollOffset.value, maxOffset.value) >= summaryHeight.value - COMPACT_SUMMARY_HEIGHT,
  );
  useAnimatedReaction(
    () => covered.value,
    (next, prev) => {
      if (next !== prev) runOnJS(setShown)(next);
    },
  );
  const fade = useAnimatedStyle(() => ({ opacity: withTiming(covered.value ? 1 : 0, { duration: 120 }) }));
  return (
    <Animated.View
      testID="summary-bar"
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[styles.summaryBar, fade]}
    >
      <StickyMacroHeader compact targetCalories={targetCalories} foods={foods} onPress={onPress} />
    </Animated.View>
  );
});

type TrayOperations = {
  copy: (source: DiaryTray, destinationDate: string, time?: string) => Promise<boolean>;
  move: (source: DiaryTray, destinationDate: string, time?: string) => Promise<boolean>;
  revisionsOf: (ids: string[]) => Record<string, number>;
};

/* Mounted only while a selection or the clipboard tray is active, so the full
   document subscription never re-renders the diary pages during ordinary browsing. */
function TrayOperationsBridge({
  opsRef,
  onSavingChange,
}: {
  opsRef: React.MutableRefObject<TrayOperations | null>;
  onSavingChange: (saving: boolean) => void;
}) {
  const ops = useSelectionTrayActions();
  opsRef.current = ops;
  useEffect(() => {
    onSavingChange(ops.saving);
  }, [ops.saving, onSavingChange]);
  useEffect(
    () => () => {
      opsRef.current = null;
      onSavingChange(false);
    },
    [opsRef, onSavingChange],
  );
  return null;
}

/* Encapsulates canonical copy (copySource + frozen retry plan + cooldown) and move mutations. */
function useSelectionTrayActions() {
  const { mealDocuments } = useMealStore();
  const { registerMealLogs } = useMealActions();
  const documents = useRef(mealDocuments);
  useLayoutEffect(() => {
    documents.current = mealDocuments;
  }, [mealDocuments]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const saving = useRef(false);
  const lastCopyCommit = useRef<{ key: string; at: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const frozen = useRef<{ key: string; plan: SelectionCopyPlan } | null>(null);

  const revisionsOf = (ids: string[]) => {
    const byId = new Map(documents.current.map((doc) => [doc.id, doc]));
    return Object.fromEntries(
      ids.flatMap((id) => {
        const doc = byId.get(id);
        return doc ? [[id, doc.updatedAt]] : [];
      }),
    );
  };

  const copy = async (source: DiaryTray, destinationDate: string, time?: string): Promise<boolean> => {
    const key = JSON.stringify([source.sourceDate, source.ids, source.revisions, destinationDate, time ?? null]);
    const now = Date.now();
    if (saving.current || (lastCopyCommit.current?.key === key && now - lastCopyCommit.current.at < PASTE_COOLDOWN_MS)) return false;
    saving.current = true;
    setBusy(true);
    try {
      let plan: SelectionCopyPlan;
      try {
        if (frozen.current?.key === key) {
          if (!selectionCopyPlanIsCurrent(frozen.current.plan, documents.current)) {
            throw new Error('Los registros cambiaron. Vuelve a seleccionarlos antes de copiar.');
          }
        } else {
          frozen.current = {
            key,
            plan: prepareSelectionCopy(
              {
                operationId: randomUUID(),
                sourceDate: source.sourceDate,
                ids: source.ids,
                revisions: source.revisions,
                destinationDate,
                time: time === CURRENT_HOUR ? chileTimeString(now) : time ?? null,
              },
              documents.current,
              randomUUID,
            ),
          };
        }
        plan = frozen.current.plan;
      } catch (error) {
        frozen.current = null;
        Alert.alert('No se pudo copiar', error instanceof Error ? error.message : 'Revisa los datos.');
        return false;
      }
      try {
        await registerMealLogs(plan.documents);
      } catch {
        Alert.alert(
          'No se pudo copiar',
          'No se pudo guardar en el teléfono. Conservamos los datos para que puedas reintentar.',
        );
        return false;
      }
      frozen.current = null;
      lastCopyCommit.current = { key, at: Date.now() };
      return true;
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const move = async (source: DiaryTray, destinationDate: string, time?: string): Promise<boolean> => {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    try {
      let updated;
      try {
        updated = prepareSelectionMove(
          {
            sourceDate: source.sourceDate,
            ids: source.ids,
            revisions: source.revisions,
            destinationDate,
            time: time === CURRENT_HOUR ? chileTimeString(Date.now()) : time ?? null,
          },
          documents.current,
        );
      } catch (error) {
        Alert.alert('No se pudo mover', error instanceof Error ? error.message : 'Revisa los datos.');
        return false;
      }
      try {
        await registerMealLogs(updated);
      } catch {
        Alert.alert('No se pudo mover', 'No se pudo guardar en el teléfono. Reintenta.');
        return false;
      }
      return true;
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return { saving: busy, copy, move, revisionsOf };
}

function SelectionBar({
  inDock = false,
  count,
  calories,
  onClose,
  onCopy,
  onMove,
  onDelete,
}: {
  inDock?: boolean;
  count: number;
  calories: number;
  onClose: () => void;
  onCopy: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const styles = useStyles();
  const theme = useTheme();
  return (
    <View style={inDock ? styles.selectionBarInDock : styles.selectionBar} testID="diary-selection-bar">
      <View style={styles.selectionFixed}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Salir de selección" style={styles.iconBtn} onPress={onClose}>
          <Icon name="x" size={17} tone="primary" />
        </TouchableOpacity>
        <View style={styles.selectionMeta} accessibilityLiveRegion="polite">
          <Text style={styles.selectionCount}>{count}</Text>
          <Text style={styles.selectionKcal}>{formatCalories(calories)} kcal</Text>
        </View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.selectionActions}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Copiar" style={styles.actionBtn} onPress={onCopy}>
          <Icon name="copy" size={15} tone="primary" />
          <Text style={styles.actionLabel}>Copiar</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Mover" style={styles.actionBtn} onPress={onMove}>
          <Icon name="arrow-right" size={15} tone="primary" />
          <Text style={styles.actionLabel}>Mover</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Eliminar" style={[styles.actionBtn, styles.deleteBtn]} onPress={onDelete}>
          <Icon name="trash-2" size={15} color={theme.colors.macroFat} />
          <Text style={[styles.actionLabel, styles.deleteLabel]}>Eliminar</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

function ClipboardTray({
  tray,
  currentDate,
  calories,
  saving,
  onClose,
  onNow,
  onModeChange,
  onPrimary,
}: {
  tray: DiaryTray;
  currentDate: string;
  calories: number;
  saving: boolean;
  onClose: () => void;
  onNow: () => void;
  onModeChange: (mode: TrayMode) => void;
  onPrimary: () => void;
}) {
  const styles = useStyles();
  const primaryLabel = trayPrimaryCtaLabel(tray, currentDate);
  const nowLabel = tray.mode === 'move' ? 'Mover ahora' : 'Pegar ahora';
  const sameDay = currentDate === tray.sourceDate;
  return (
    <View style={styles.trayWrap} testID="diary-clipboard-tray">
      <View style={styles.tray}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Vaciar portapapeles"
          disabled={saving}
          style={styles.iconBtn}
          onPress={onClose}
        >
          <Icon name="x" size={16} tone="primary" />
        </TouchableOpacity>
        <View style={styles.trayInfo}>
          <Text style={styles.traySummary} numberOfLines={1}>
            {traySummaryLabel(tray.entries)} · {formatCalories(calories)} kcal
          </Text>
          <View style={styles.modeSwitch}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Modo copiar"
              accessibilityState={{ selected: tray.mode === 'copy' }}
              style={[styles.modeBtn, tray.mode === 'copy' && styles.modeBtnActive]}
              onPress={() => onModeChange('copy')}
            >
              <Text style={[styles.modeText, tray.mode === 'copy' && styles.modeTextActive]}>Copiar</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Modo mover"
              accessibilityState={{ selected: tray.mode === 'move' }}
              style={[styles.modeBtn, tray.mode === 'move' && styles.modeBtnActive]}
              onPress={() => onModeChange('move')}
            >
              <Text style={[styles.modeText, tray.mode === 'move' && styles.modeTextActive]}>Mover</Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={[styles.trayActions, saving && { opacity: 0.55 }]}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={primaryLabel} disabled={saving} style={styles.primaryBtn} onPress={onPrimary}>
            {sameDay ? <Icon name="clock" size={14} tone="onPrimary" /> : null}
            <Text style={styles.primaryLabel}>{primaryLabel}</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={nowLabel} disabled={saving} style={styles.actionBtn} onPress={onNow}>
            <Icon name="clock" size={14} tone="primary" />
            <Text style={styles.actionLabel}>{nowLabel}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  summary: { paddingVertical: t.space.sm },
  summaryBar: { position: 'absolute', top: 0, left: 0, right: 0 },
  selectionBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 8,
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 10, paddingVertical: 10,
    backgroundColor: t.colors.surface, borderTopWidth: t.border.hairline, borderTopColor: t.colors.border,
  },
  selectionBarInDock: {
    flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6,
  },
  selectionFixed: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 8,
    borderRightWidth: t.border.hairline, borderRightColor: t.colors.border,
  },
  selectionMeta: { justifyContent: 'center' },
  selectionCount: { fontFamily: font.displaySmall, fontSize: 15, lineHeight: 17, color: t.colors.text, fontVariant: ['tabular-nums'] },
  selectionKcal: { fontFamily: font.regular, fontSize: 11, lineHeight: 13, color: t.colors.textSecondary, fontVariant: ['tabular-nums'] },
  selectionActions: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  iconBtn: {
    width: 36, height: 36, borderRadius: 12, backgroundColor: t.colors.track,
    alignItems: 'center', justifyContent: 'center',
  },
  actionBtn: {
    minHeight: 40, paddingHorizontal: 10, borderRadius: 12,
    borderWidth: t.border.hairline, borderColor: t.colors.lineStrong, backgroundColor: t.colors.surface,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
  },
  actionLabel: { fontFamily: font.semibold, fontSize: 12.5, color: t.colors.text },
  deleteBtn: { borderColor: `${t.colors.macroFat}52`, backgroundColor: `${t.colors.macroFat}14` },
  deleteLabel: { color: t.colors.macroFat },
  trayWrap: { position: 'absolute', bottom: 10, left: 12, right: 12, zIndex: 8 },
  tray: {
    flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8,
    backgroundColor: t.colors.surface, borderRadius: 16,
    borderWidth: t.border.hairline, borderColor: t.colors.lineStrong,
    shadowColor: t.colors.shadow, shadowOffset: { width: 0, height: 8 },
    shadowOpacity: t.scheme === 'dark' ? 0.45 : 0.12, shadowRadius: 16, elevation: 6,
  },
  trayInfo: { flex: 1, minWidth: 0, gap: 4 },
  trayActions: { gap: 4 },
  traySummary: { fontFamily: font.semibold, fontSize: 12.5, color: t.colors.text, fontVariant: ['tabular-nums'] },
  modeSwitch: { flexDirection: 'row', alignSelf: 'flex-start', padding: 2, borderRadius: 8, backgroundColor: t.colors.track },
  modeBtn: { minHeight: 22, paddingHorizontal: 8, borderRadius: 6, justifyContent: 'center' },
  modeBtnActive: {
    backgroundColor: t.colors.surface,
    shadowColor: t.colors.shadow, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.12, shadowRadius: 2, elevation: 1,
  },
  modeText: { fontFamily: font.semibold, fontSize: 11, color: t.colors.textSecondary },
  modeTextActive: { color: t.colors.text },
  primaryBtn: {
    minHeight: 40, paddingHorizontal: 12, borderRadius: 12, backgroundColor: t.colors.primary,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
  },
  primaryLabel: { fontFamily: font.semibold, fontSize: 12.5, color: t.colors.onPrimary },
  emptyDrop: { marginHorizontal: 20, marginTop: 14, padding: 16, gap: 12 },
  emptyDropHead: { gap: 2 },
  emptyDropTitle: { fontFamily: font.displaySmall, fontSize: 17, color: t.colors.text },
  quickGrid: { gap: 8 },
  quickGridRow: { flexDirection: 'row', gap: 8 },
  quickGridCell: {
    flex: 1, minHeight: 42, borderRadius: 12,
    backgroundColor: t.colors.track, alignItems: 'center', justifyContent: 'center',
  },
  quickGridOrigin: { borderWidth: 1.5, borderColor: t.colors.primary },
  quickGridText: { fontFamily: font.semibold, fontSize: 13.5, color: t.colors.text, fontVariant: ['tabular-nums'] },
  emptyGhostBtn: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12 },
  emptyGhostText: { fontFamily: font.semibold, fontSize: 13, color: t.colors.textSecondary },
}));
