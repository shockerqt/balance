import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ScrollView, TouchableOpacity, View } from 'react-native';
import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { useReducedMotion, type SharedValue } from 'react-native-reanimated';
import type { LoggedFoodItem } from '@/hooks/use-meal-store';
import { formatHour, QUICK_HOURS } from '@/lib/diary-clipboard';
import { buildMealGroups, type MealGroup } from '@/lib/meal-groups';
import { formatCalories, formatMacroGrams, sumNutrition } from '@/lib/nutrition';
import { font, makeStyles } from '@/theme';
import { Icon, Text } from '@/components/ui';
import type { FeedActions, HourRailFeedHandle } from './hour-rail-feed';

function macroLabel(foods: LoggedFoodItem[]) {
  const n = sumNutrition(foods);
  return `P ${formatMacroGrams(n.protein)} · C ${formatMacroGrams(n.carbs)} · G ${formatMacroGrams(n.fat)}`;
}
const keyExtractor = (group: MealGroup) => group.key;

const FoodRow = React.memo(function FoodRow({
  food,
  first,
  actions,
  selected,
  copied,
  moving,
  showMacros,
}: {
  food: LoggedFoodItem;
  first: boolean;
  actions: FeedActions;
  selected: boolean;
  copied: boolean;
  moving: boolean;
  showMacros: boolean;
}) {
  const styles = useStyles();
  const calories = formatCalories(food.calories);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`${food.name}, ${food.portion}, ${calories} kilocalorías${showMacros ? `, ${macroLabel([food])}` : ''}${copied ? ', copiado' : ''}${moving ? ', en tránsito' : ''}`}
      accessibilityState={{ selected: actions.isSelectionMode ? selected : undefined }}
      activeOpacity={0.7}
      delayPressIn={0}
      style={[
        styles.row,
        !first && styles.divider,
        selected && styles.rowSelected,
        !selected && copied && styles.rowCopied,
        moving && styles.rowMoving,
      ]}
      onPress={() =>
        actions.isSelectionMode && actions.onToggleSelectFood
          ? actions.onToggleSelectFood(food.id)
          : actions.onSelectFood(food)
      }
      onLongPress={() => actions.onLongPressFood?.(food)}
    >
      {actions.isSelectionMode ? (
        <View style={[styles.check, selected && styles.checkOn]}>
          {selected ? <View style={styles.checkGlyph} /> : null}
        </View>
      ) : null}
      <View style={styles.main}>
        <View style={styles.titleLine}>
          <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
            {food.name}
          </Text>
          {copied && !actions.isSelectionMode ? (
            <View style={styles.copiedTag}>
              <Text style={styles.copiedTagText}>Copiado</Text>
            </View>
          ) : null}
        </View>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {food.portion}
          {showMacros
            ? ` · ${formatMacroGrams(food.protein)}P · ${formatMacroGrams(food.carbs)}C · ${formatMacroGrams(food.fat)}G`
            : ''}
        </Text>
      </View>
      <Text variant="number">{calories}</Text>
    </TouchableOpacity>
  );
});

/** One hour: header (tri-state check, hour, total, + or Pegar/Mover aquí) and its list card. */
const Group = React.memo(function Group({
  group,
  first,
  actions,
  selectedFoodIds,
  copiedFoodIds,
  movingFoodIds,
  showMacros,
}: {
  group: MealGroup;
  first: boolean;
  actions: FeedActions;
  selectedFoodIds?: ReadonlySet<string>;
  copiedFoodIds?: ReadonlySet<string>;
  movingFoodIds?: ReadonlySet<string>;
  showMacros: boolean;
}) {
  const styles = useStyles();
  const selectedCount = selectedFoodIds ? group.ids.filter((id) => selectedFoodIds.has(id)).length : 0;
  const groupMark: 'all' | 'some' | 'none' =
    selectedCount === group.ids.length && group.ids.length > 0 ? 'all' : selectedCount > 0 ? 'some' : 'none';
  const showTrayDrop = Boolean(actions.trayMode && !actions.isSelectionMode);
  const sameMoveOrigin = Boolean(
    actions.trayMode === 'move' && actions.isTraySourceDate && actions.singleOriginHour === group.hour,
  );

  return (
    <View>
      <View style={[styles.header, first && { paddingTop: 0 }]}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`Comidas de las ${group.hour}, ${formatCalories(group.calories)} kilocalorías${showMacros ? `, ${macroLabel(group.foods)}` : ''}`}
          accessibilityHint={
            actions.isSelectionMode
              ? 'Selecciona o quita todas las comidas de esta hora'
              : 'Mantén presionado para seleccionar esta hora'
          }
          accessibilityState={
            actions.isSelectionMode
              ? { checked: groupMark === 'all' ? true : groupMark === 'some' ? 'mixed' : false }
              : undefined
          }
          disabled={!actions.isSelectionMode && !actions.onLongPressGroup}
          delayPressIn={0}
          style={styles.headerLabel}
          onPress={() => actions.isSelectionMode && actions.onToggleSelectGroup?.(group.ids)}
          onLongPress={() => actions.onLongPressGroup?.(group.ids)}
        >
          {actions.isSelectionMode ? (
            <View style={[styles.check, groupMark !== 'none' && styles.checkOn]}>
              {groupMark === 'all' ? <View style={styles.checkGlyph} /> : null}
              {groupMark === 'some' ? <View style={styles.minusGlyph} /> : null}
            </View>
          ) : null}
          <Text variant="hour">{group.hour}</Text>
          <Text variant="caption" tone="secondary">
            {formatCalories(group.calories)} kcal
          </Text>
          {showMacros ? (
            <Text variant="label" tone="secondary" numberOfLines={1} style={{ flexShrink: 1 }}>
              {macroLabel(group.foods)}
            </Text>
          ) : null}
        </TouchableOpacity>
        {showTrayDrop && !sameMoveOrigin ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`${actions.trayMode === 'move' ? 'Mover' : 'Pegar'} a las ${group.hour}`}
            delayPressIn={0}
            style={styles.inlineDrop}
            onPress={() => actions.onDropAtHour?.(group.hour)}
          >
            <Icon name={actions.trayMode === 'move' ? 'arrow-right' : 'clipboard'} size={13} tone="primary" />
            <Text style={styles.inlineDropText}>{actions.trayMode === 'move' ? 'Mover aquí' : 'Pegar'}</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Agregar a las ${group.hour}`}
            disabled={Boolean(actions.isSelectionMode || actions.trayMode)}
            delayPressIn={0}
            style={[styles.add, (actions.isSelectionMode || actions.trayMode) && styles.addHidden]}
            onPress={() => actions.onAddAtHour(group.hour)}
          >
            <Icon name="plus" size={16} tone="primary" />
          </TouchableOpacity>
        )}
      </View>
      <View style={styles.card}>
        {group.foods.map((food, index) => (
          <FoodRow
            key={food.id}
            food={food}
            first={index === 0}
            actions={actions}
            showMacros={showMacros}
            selected={selectedFoodIds?.has(food.id) ?? false}
            copied={copiedFoodIds?.has(food.id) ?? false}
            moving={movingFoodIds?.has(food.id) ?? false}
          />
        ))}
      </View>
    </View>
  );
});

/** Comidas del dia agrupadas por hora. Conserva la seleccion multiple y el reciclado de celdas. */
export const MealGroupFeed = React.memo(function MealGroupFeed({
  foods,
  ref,
  empty,
  showMacros = false,
  scrollOffset,
  ...actions
}: FeedActions & {
  showMacros?: boolean;
  scrollOffset?: SharedValue<number>;
  foods: LoggedFoodItem[];
  ref?: React.Ref<HourRailFeedHandle>;
  empty: React.ReactElement;
}) {
  const styles = useStyles();
  const reducedMotion = useReducedMotion();
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const rawMax = Math.max(0, content - viewport);
  const runway = rawMax > 0 ? Math.max(0, 216 - rawMax) : 0;
  const snap = (offset: number) => {
    if (!scrollOffset || rawMax <= 0 || offset <= 0 || offset >= 216) return;
    list.current?.scrollToOffset({ offset: offset < 108 ? 0 : 216, animated: !reducedMotion });
  };
  const list = useRef<{ scrollToOffset: (options: { offset: number; animated: boolean }) => unknown } | null>(null);
  const attach = useCallback((value: typeof list.current) => {
    list.current = value;
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      resetScroll: () => {
        list.current?.scrollToOffset({ offset: 0, animated: false });
      },
    }),
    [],
  );
  useEffect(() => {
    if (scrollOffset && content > 0 && viewport > 0 && rawMax <= 0) {
      scrollOffset.value = 0;
      list.current?.scrollToOffset({ offset: 0, animated: false });
    }
  }, [content, viewport, rawMax, scrollOffset]);

  const groups = useMemo(() => buildMealGroups(foods), [foods]);
  const foodIds = useMemo(() => new Set(foods.map((food) => food.id)), [foods]);
  const loggedHourPrefixes = useMemo(() => new Set(groups.map((group) => group.hour.slice(0, 2))), [groups]);
  const live = useRef({ actions, foodIds });
  live.current = { actions, foodIds };

  // Stable adapters reject delayed events from foods that are no longer on this day.
  const handlers: FeedActions = useMemo(
    () => ({
      onAddAtHour: (hour) => live.current.actions.onAddAtHour(hour),
      onSelectFood: (food) => {
        if (live.current.foodIds.has(food.id)) live.current.actions.onSelectFood(food);
      },
      onLongPressFood: (food) => {
        if (live.current.foodIds.has(food.id)) live.current.actions.onLongPressFood?.(food);
      },
      onLongPressGroup: (ids) => {
        if (ids.every((id) => live.current.foodIds.has(id))) live.current.actions.onLongPressGroup?.(ids);
      },
      onToggleSelectFood: (id) => {
        if (live.current.foodIds.has(id)) live.current.actions.onToggleSelectFood?.(id);
      },
      onToggleSelectGroup: (ids) => {
        if (ids.every((id) => live.current.foodIds.has(id))) live.current.actions.onToggleSelectGroup?.(ids);
      },
      onDropAtHour: (hour) => live.current.actions.onDropAtHour?.(hour),
      onCustomHour: () => live.current.actions.onCustomHour?.(),
    }),
    [],
  );

  const groupActions = useMemo(
    () => ({
      ...handlers,
      isSelectionMode: actions.isSelectionMode,
      trayMode: actions.trayMode,
      singleOriginHour: actions.singleOriginHour,
      isTraySourceDate: actions.isTraySourceDate,
    }),
    [handlers, actions.isSelectionMode, actions.trayMode, actions.singleOriginHour, actions.isTraySourceDate],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: MealGroup; index: number }) => (
      <Group
        group={item}
        first={index === 0}
        actions={groupActions}
        selectedFoodIds={actions.selectedFoodIds}
        copiedFoodIds={actions.copiedFoodIds}
        movingFoodIds={actions.movingFoodIds}
        showMacros={showMacros}
      />
    ),
    [groupActions, actions.selectedFoodIds, actions.copiedFoodIds, actions.movingFoodIds, showMacros],
  );

  const quickStrip = useMemo(() => {
    if (!actions.trayMode || actions.isSelectionMode || groups.length === 0) return null;
    const moving = actions.trayMode === 'move';
    return (
      <View style={styles.quickStrip} testID="populated-quick-hours">
        <View style={styles.quickStripHead}>
          <Text variant="caption" tone="secondary" style={styles.quickStripTitle}>
            {moving ? 'Mover a otra hora' : 'Horas rápidas'}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Hora exacta"
            style={styles.ghostBtn}
            onPress={() => handlers.onCustomHour?.()}
          >
            <Icon name="clock" size={13} tone="secondary" />
            <Text style={styles.ghostBtnText}>Hora exacta</Text>
          </TouchableOpacity>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickStripRow}>
          {QUICK_HOURS.map((h) => {
            const label = formatHour(h);
            const hourKey = String(h).padStart(2, '0');
            const isOrigin = actions.singleOriginHour === label;
            const isLogged = loggedHourPrefixes.has(hourKey);
            return (
              <TouchableOpacity
                key={h}
                accessibilityRole="button"
                accessibilityLabel={`${moving ? 'Mover' : 'Pegar'} a las ${label}`}
                style={[styles.quickPill, isOrigin && styles.quickPillOrigin]}
                onPress={() => handlers.onDropAtHour?.(label)}
              >
                <Text style={styles.quickPillText}>{label}</Text>
                {isLogged ? <View style={styles.quickDot} /> : null}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>
    );
  }, [actions.trayMode, actions.isSelectionMode, actions.singleOriginHour, groups.length, loggedHourPrefixes, handlers, styles]);

  const bottomSpace = actions.isSelectionMode || actions.trayMode ? 120 : 16;
  const feedExtraData = useMemo(
    () => ({
      isSelectionMode: actions.isSelectionMode,
      selectedFoodIds: actions.selectedFoodIds,
      copiedFoodIds: actions.copiedFoodIds,
      movingFoodIds: actions.movingFoodIds,
      trayMode: actions.trayMode,
      singleOriginHour: actions.singleOriginHour,
      isTraySourceDate: actions.isTraySourceDate,
      showMacros,
    }),
    [
      actions.isSelectionMode,
      actions.selectedFoodIds,
      actions.copiedFoodIds,
      actions.movingFoodIds,
      actions.trayMode,
      actions.singleOriginHour,
      actions.isTraySourceDate,
      showMacros,
    ],
  );

  return (
    <AnimatedLegendList
      ref={attach}
      scrollEnabled={!scrollOffset || rawMax > 0}
      sharedValues={scrollOffset ? { scrollOffset } : undefined}
      onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
      onContentSizeChange={(_width, height) => setContent(Math.max(0, height - runway))}
      onScrollEndDrag={(event) => {
        if (!event.nativeEvent.velocity?.y) snap(event.nativeEvent.contentOffset.y);
      }}
      onMomentumScrollEnd={(event) => snap(event.nativeEvent.contentOffset.y)}
      data={groups}
      extraData={feedExtraData}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      recycleItems
      maintainVisibleContentPosition={false}
      drawDistance={250}
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={quickStrip}
      ListEmptyComponent={empty}
      contentContainerStyle={[
        styles.content,
        scrollOffset ? { paddingTop: 336, paddingBottom: bottomSpace + runway } : { paddingBottom: bottomSpace },
      ]}
    />
  );
});

const useStyles = makeStyles((t) => ({
  content: { paddingTop: 2, paddingBottom: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: t.space.xl, paddingTop: t.space.md, paddingBottom: 4 },
  headerLabel: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  add: { width: 44, height: 36, borderRadius: t.radius.sm, borderWidth: t.border.hairline, borderColor: t.colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
  addHidden: { opacity: 0 },
  inlineDrop: {
    height: 34, paddingHorizontal: 11, borderRadius: 999,
    backgroundColor: t.colors.track, flexDirection: 'row', alignItems: 'center', gap: 5,
  },
  inlineDropText: { fontFamily: font.semibold, fontSize: 12.5, color: t.colors.text },
  card: {
    marginHorizontal: t.space.xl, backgroundColor: t.colors.surface,
    borderWidth: t.border.hairline, borderColor: t.colors.border, borderRadius: t.radius.lg, overflow: 'hidden',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: t.space.md, minHeight: 48, paddingHorizontal: 14 },
  rowSelected: { backgroundColor: `${t.colors.text}${t.scheme === 'dark' ? '1C' : '0F'}` },
  rowCopied: { backgroundColor: `${t.colors.text}${t.scheme === 'dark' ? '14' : '0B'}` },
  rowMoving: { opacity: 0.44 },
  divider: { borderTopWidth: t.border.hairline, borderTopColor: t.colors.track },
  main: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  copiedTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: t.colors.track },
  copiedTagText: { fontFamily: font.semibold, fontSize: 10.5, color: t.colors.textSecondary },
  check: {
    width: 20, height: 20, borderRadius: 10,
    borderWidth: 1.5, borderColor: t.colors.lineStrong, alignItems: 'center', justifyContent: 'center',
  },
  checkOn: { backgroundColor: t.colors.primary, borderColor: t.colors.primary },
  checkGlyph: {
    width: 9, height: 5, borderLeftWidth: 2, borderBottomWidth: 2, borderColor: t.colors.onPrimary,
    transform: [{ translateY: -1 }, { rotate: '-45deg' }],
  },
  minusGlyph: { width: 9, height: 2, borderRadius: 1, backgroundColor: t.colors.onPrimary },
  quickStrip: {
    marginHorizontal: t.space.xl, marginBottom: t.space.md, paddingVertical: 12, paddingHorizontal: 14,
    backgroundColor: t.colors.surface, borderWidth: t.border.hairline, borderColor: t.colors.border,
    borderRadius: t.radius.lg, gap: 8,
  },
  quickStripHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  quickStripTitle: { fontFamily: font.semibold, fontSize: 12.5 },
  ghostBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 28, paddingHorizontal: 4 },
  ghostBtnText: { fontFamily: font.semibold, fontSize: 12.5, color: t.colors.textSecondary },
  quickStripRow: { flexDirection: 'row', gap: 6 },
  quickPill: {
    width: 64, minHeight: 38, borderRadius: 12, backgroundColor: t.colors.track,
    alignItems: 'center', justifyContent: 'center', gap: 2,
  },
  quickPillOrigin: { borderWidth: 1.5, borderColor: t.colors.primary },
  quickPillText: { fontFamily: font.semibold, fontSize: 13, color: t.colors.text, fontVariant: ['tabular-nums'] },
  quickDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: t.colors.primary, opacity: 0.5 },
}));
