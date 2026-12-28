import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, TouchableOpacity } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { useRouter } from 'expo-router';
import { font, useTheme } from '@/theme';
import { useMealDay } from '@/hooks/use-meal-store';
import { Icon, Text } from '@/components/ui';
import Animated, { runOnJS, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, type DerivedValue, type SharedValue } from 'react-native-reanimated';
import { DateSwipe } from './date-swipe';
import { useWeekStripSwipe } from './use-week-strip-swipe';
import { DAY_NAMES, MONTH_NAMES, dateIdToEpochDay, epochDayToDateId, buildWeekGroup, generateWeeksWindow, getMondayDateId, parseDateId, shiftDateId, todayId } from '@/lib/dates';

interface DateStripHeaderProps {
  pagerPosition?: SharedValue<number>;
  pagerInteraction?: SharedValue<number>;
  active?: boolean;
  selectedDateId: string;
  onSelectDate: (dateId: string) => void;
  onShiftDate: (days: number) => void;
  /** Tocar el título estando en hoy. Sin esta prop, el título de hoy no responde. */
  onPressToday?: () => void;
}

/* Cabecera de alto constante: 48 de título y 60 de semana. Nada aquí cambia
   de tamaño con el scroll ni con el arrastre, así que ningún frame vuelve a
   calcular layout. Por eso el texto tiene un tope de escala. */
export const DATE_HEADER_HEIGHT = 108;
const TITLE_ROW = 48;
const WEEK_ROW = 60;
const TITLE_MAX_SCALE = 1.3;
/** Con más, el punto del día no cabe en los 52 de la pastilla. */
const DAY_MAX_SCALE = 1.08;
/** Lunes 5 de enero de 1970: origen para numerar semanas. */
const FIRST_MONDAY = 4;
type Day = ReturnType<typeof buildWeekGroup>['days'][number];
type Presentation = {
  /** Día que ocupa la mayor parte de la pantalla. Cambia una vez por página, al cruzar la mitad. */
  visibleDay: DerivedValue<number>;
  /** Semana mostrada, numerada desde FIRST_MONDAY. Solo es fraccionaria entre domingo y lunes. */
  shownWeek: DerivedValue<number>;
  weekOffset: SharedValue<number>;
  weekPhase: SharedValue<number>;
};
const WEEK_LETTERS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
function dateLabel(dateId: string, today: string) {
  const date = parseDateId(dateId);
  const weekday = DAY_NAMES[date.getUTCDay()];
  const title = dateId === today ? 'Hoy' : dateId === shiftDateId(today, -1) ? 'Ayer' : dateId === shiftDateId(today, 1) ? 'Mañana' : weekday;
  const month = MONTH_NAMES[date.getUTCMonth()].toLocaleLowerCase('es');
  const year = date.getUTCFullYear() !== parseDateId(today).getUTCFullYear() ? date.getUTCFullYear() : null;
  return {
    text: `${title} · ${date.getUTCDate()} ${month.slice(0, 3)}${year ? ` ${year}` : ''}`,
    spoken: `${title}, ${weekday.toLocaleLowerCase('es')} ${date.getUTCDate()} de ${month}${year ? ` de ${year}` : ''}`,
  };
}
export function DateStripHeader(props: DateStripHeaderProps) {
  if (props.pagerPosition) return <ProgressDateStripHeader {...props} pagerPosition={props.pagerPosition} />;
  return <HeaderContent {...props} />;
}
function ProgressDateStripHeader(props: DateStripHeaderProps & {
  pagerPosition: SharedValue<number>;
}) {
  const { pagerPosition, selectedDateId, active = true } = props;
  const width = useSharedValue(1);
  const [browse, setBrowse] = useState({ selectedDateId, weekDateId: null as string | null });
  if (browse.selectedDateId !== selectedDateId) setBrowse({ selectedDateId, weekDateId: null });
  const browsedDateId = browse.selectedDateId === selectedDateId ? browse.weekDateId : null;
  const browseWeek = useCallback((weekDateId: string) => {
    setBrowse({ selectedDateId, weekDateId: getMondayDateId(weekDateId) === getMondayDateId(selectedDateId) ? null : weekDateId });
  }, [selectedDateId]);
  const showSelectedWeek = useCallback(() => setBrowse({ selectedDateId, weekDateId: null }), [selectedDateId]);
  const { gesture, offset, phase, setWidth } = useWeekStripSwipe({ dateId: browsedDateId ?? selectedDateId, active,
    width, interaction: props.pagerInteraction, onSelectDate: browseWeek });
  const interaction = props.pagerInteraction;
  // A content swipe takes visual precedence if another touch starts the pager.
  const weekPhase = useDerivedValue(() => (interaction?.value ?? 0) === 0 ? phase.value : 0);
  const selectedDayEpoch = dateIdToEpochDay(selectedDateId);
  // The canonical date advances only at accepted idle; chained native swipes
  // can travel much farther. Recenter bounded visual windows with headroom.
  const [window, setWindow] = useState({ dateId: selectedDateId, day: selectedDayEpoch });
  if (window.dateId !== selectedDateId) setWindow({ dateId: selectedDateId, day: selectedDayEpoch });
  const visualDay = window.dateId === selectedDateId ? window.day : selectedDayEpoch;
  const windowDay = useSharedValue(visualDay);
  const live = useRef({ dateId: selectedDateId, active: active, mounted: true });
  useLayoutEffect(() => {
    live.current = { dateId: selectedDateId, active: active, mounted: true };
    windowDay.value = visualDay;
    return () => { live.current.mounted = false; };
  }, [selectedDateId, active, visualDay, windowDay]);
  const moveWindow = useCallback((expectedDate: string) => {
    if (!live.current.mounted || !live.current.active || live.current.dateId !== expectedDate) return;
    // Read the latest position, never a potentially stale queued target.
    const day = Math.floor(pagerPosition.value);
    setWindow(previous => previous.dateId === expectedDate && previous.day === day ? previous : { dateId: expectedDate, day });
  }, [pagerPosition]);
  useAnimatedReaction(() => pagerPosition.value, position => {
    if (!active || weekPhase.value !== 0 || Math.abs(position - windowDay.value) < 4) return;
    windowDay.value = Math.floor(position);
    runOnJS(moveWindow)(selectedDateId);
  });
  const visualDateId = epochDayToDateId(visualDay);
  const browsedDay = browsedDateId ? dateIdToEpochDay(browsedDateId) : null;
  const visibleDay = useDerivedValue(() => Math.round(pagerPosition.value));
  const shownWeek = useDerivedValue(() => {
    const day = (browsedDay ?? pagerPosition.value) - FIRST_MONDAY;
    const week = Math.floor(day / 7);
    // Only the Sunday to Monday interval reveals the adjacent week, reversibly.
    return week + Math.max(0, day - week * 7 - 6);
  });
  const presentation = useMemo(
    () => ({ visibleDay, shownWeek, weekOffset: offset, weekPhase }),
    [visibleDay, shownWeek, offset, weekPhase],
  );
  return <HeaderContent {...props} visualDateId={visualDateId} browsedDateId={browsedDateId} onShowSelectedWeek={showSelectedWeek}
    presentation={presentation} weekGesture={gesture} width={width} onWidth={setWidth} />;
}
function HeaderContent({ selectedDateId, onSelectDate, onShiftDate, onPressToday, onShowSelectedWeek, visualDateId = selectedDateId, browsedDateId, presentation, weekGesture, width, onWidth }: DateStripHeaderProps & {
  onShowSelectedWeek?: () => void; visualDateId?: string; browsedDateId?: string | null; presentation?: Presentation; weekGesture?: ReturnType<typeof useWeekStripSwipe>['gesture']; width?: SharedValue<number>; onWidth?: (width: number) => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const today = todayId();
  const isToday = selectedDateId === today;
  const label = dateLabel(selectedDateId, today);
  const titleAction = !isToday ? 'Volver a hoy' : onPressToday ? 'Subir al inicio' : null;
  const pressTitle = () => {
    if (!isToday) return onSelectDate(today);
    onShowSelectedWeek?.();
    onPressToday?.();
  };
  const monday = getMondayDateId(browsedDateId ?? visualDateId);
  return <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
    <View style={styles.titleRow}>
      <TouchableOpacity testID="date-title" accessible accessibilityRole="adjustable" accessibilityLabel={label.spoken}
        accessibilityHint="Desliza hacia arriba o abajo para cambiar de día"
        accessibilityActions={[{ name: 'increment', label: 'Día siguiente' }, { name: 'decrement', label: 'Día anterior' },
          ...(titleAction ? [{ name: 'activate', label: titleAction }] : [])]}
        onAccessibilityAction={(event: { nativeEvent: { actionName: string } }) => {
          const action = event.nativeEvent.actionName;
          if (action === 'increment') onShiftDate(1);
          else if (action === 'decrement') onShiftDate(-1);
          else if (action === 'activate' && titleAction) pressTitle();
        }}
        disabled={!titleAction} activeOpacity={0.7} onPress={pressTitle} style={styles.titleBox}>
        {presentation ? <TitleLayerList selectedDateId={visualDateId} today={today} presentation={presentation} /> : <DateLabel text={label.text} />}
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Elegir fecha" hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        style={styles.calendar} onPress={() => router.push('/date-picker')}>
        <Icon name="calendar" size={18} tone="primary" />
      </TouchableOpacity>
    </View>
    <WeekStripSection
      monday={monday}
      selectedDateId={selectedDateId}
      today={today}
      presentation={presentation}
      weekGesture={weekGesture}
      width={width}
      onWidth={onWidth}
      onSelectDate={onSelectDate}
    />
  </View>;
}

const TitleLayerList = React.memo(function TitleLayerList({
  selectedDateId,
  today,
  presentation,
}: {
  selectedDateId: string;
  today: string;
  presentation: Presentation;
}) {
  const labels = useMemo(() => Array.from({ length: 15 }, (_, i) => {
    const dateId = shiftDateId(selectedDateId, i - 7);
    return { dateId, day: dateIdToEpochDay(dateId), text: dateLabel(dateId, today).text };
  }), [selectedDateId, today]);
  return <>{labels.map(item => <ProgressDateLabel key={item.dateId} {...item} presentation={presentation} />)}</>;
});

const WeekStripSection = React.memo(function WeekStripSection({
  monday,
  selectedDateId,
  today,
  presentation,
  weekGesture,
  width,
  onWidth,
  onSelectDate,
}: {
  monday: string;
  selectedDateId: string;
  today: string;
  presentation?: Presentation;
  weekGesture?: ReturnType<typeof useWeekStripSwipe>['gesture'];
  width?: SharedValue<number>;
  onWidth?: (width: number) => void;
  onSelectDate: (dateId: string) => void;
}) {
  const week = useMemo(() => buildWeekGroup(monday, 0, today), [monday, today]);
  const weeks = useMemo(() => generateWeeksWindow(monday, 1, 1, today), [monday, today]);
  if (presentation && weekGesture && width) {
    return (
      <GestureDetector gesture={weekGesture}>
        <Animated.View testID="week-viewport" collapsable={false} style={styles.weekViewport} onLayout={event => onWidth?.(event.nativeEvent.layout.width)}>
          {weeks.map((item, index) => <ProgressWeek key={item.startDateId} week={item} offset={index - 1} today={today}
            weekIndex={(dateIdToEpochDay(item.startDateId) - FIRST_MONDAY) / 7} width={width} presentation={presentation} selectedDateId={selectedDateId} onSelectDate={onSelectDate} />)}
        </Animated.View>
      </GestureDetector>
    );
  }
  return (
    <DateSwipe days={7}>
      <View testID="week-viewport" style={styles.weekViewport}>
        <View style={styles.daysRow}>
          {week.days.map((item, index) => <DayPill key={item.dateId} item={item} letter={WEEK_LETTERS[index]} today={today}
            selected={item.dateId === selectedDateId} onSelectDate={onSelectDate} />)}
        </View>
      </View>
    </DateSwipe>
  );
});

function DateLabel({ text }: { text: string }) {
  return <Text variant="dayTitle" numberOfLines={1} maxFontSizeMultiplier={TITLE_MAX_SCALE}>{text}</Text>;
}
function ProgressDateLabel({ day, text, dateId, presentation }: { day: number; text: string; dateId: string; presentation: Presentation }) {
  const { visibleDay } = presentation;
  const animated = useAnimatedStyle(() => ({ opacity: visibleDay.value === day ? 1 : 0 }));
  return <Animated.View testID={`date-label-${dateId}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[styles.titleLayer, animated]}><DateLabel text={text} /></Animated.View>;
}
function ProgressWeek({ week, offset, weekIndex, width, presentation, selectedDateId, today, onSelectDate }: {
  week: ReturnType<typeof buildWeekGroup>; offset: number; weekIndex: number; width: SharedValue<number>; presentation: Presentation;
  selectedDateId: string; today: string; onSelectDate: (date: string) => void;
}) {
  const { shownWeek, weekOffset, weekPhase } = presentation;
  const animated = useAnimatedStyle(() => {
    const distance = weekPhase.value ? offset - weekOffset.value : weekIndex - shownWeek.value;
    return { transform: [{ translateX: distance * width.value }] };
  });
  return <Animated.View testID={`week-layer-${offset}`} accessibilityElementsHidden={offset !== 0} importantForAccessibility={offset === 0 ? 'auto' : 'no-hide-descendants'}
    style={[styles.daysRow, styles.weekLayer, animated]}>
    {week.days.map((item, index) => <DayPill key={item.dateId} item={item} letter={WEEK_LETTERS[index]} today={today} selected={item.dateId === selectedDateId}
      presentation={presentation} onSelectDate={onSelectDate} />)}
  </Animated.View>;
}
/** One face of a day cell: the resting look or the selected (ink) look. */
function DayFace({ item, letter: letterName, logged, future, inverted }: {
  item: Day; letter: string; logged: boolean; future: boolean; inverted: boolean;
}) {
  const theme = useTheme();
  const c = theme.colors;
  const ink = inverted ? c.onPrimary : future ? c.textSecondary : c.text;
  return <>
    <Text variant="label" maxFontSizeMultiplier={DAY_MAX_SCALE} style={{ color: inverted ? c.onPrimary : c.textSecondary }}>{letterName}</Text>
    <Text maxFontSizeMultiplier={DAY_MAX_SCALE} style={[styles.dayNumber, { color: ink }]}>{item.dayNumber}</Text>
    <View style={[styles.mark, logged && { backgroundColor: ink }]} />
  </>;
}
function DayPill({ item, letter, today, selected, presentation, onSelectDate }: {
  item: Day; letter: string; today: string; selected: boolean; presentation?: Presentation; onSelectDate: (date: string) => void;
}) {
  const theme = useTheme();
  const logged = useMealDay(item.dateId).foods.length > 0;
  const future = item.dateId > today;
  const date = parseDateId(item.dateId);
  return <TouchableOpacity accessibilityRole="button"
    accessibilityLabel={`${DAY_NAMES[date.getUTCDay()]} ${date.getUTCDate()} de ${MONTH_NAMES[date.getUTCMonth()].toLocaleLowerCase('es')}${logged ? ', con registros' : ''}`}
    accessibilityState={{ selected }} testID={`day-${item.dateId}`} onPress={() => onSelectDate(item.dateId)} style={styles.dayTouch}>
    {presentation ? <ProgressDayPill day={dateIdToEpochDay(item.dateId)} presentation={presentation}
      rest={<DayFace item={item} letter={letter} logged={logged} future={future} inverted={false} />}
      active={<DayFace item={item} letter={letter} logged={logged} future={future} inverted />} />
      : <View style={[styles.dayPill, selected && { backgroundColor: theme.colors.primary }]}>
        <DayFace item={item} letter={letter} logged={logged} future={future} inverted={selected} />
      </View>}
  </TouchableOpacity>;
}
function ProgressDayPill({ day, presentation, rest, active }: { day: number; presentation: Presentation; rest: React.ReactNode; active: React.ReactNode }) {
  const theme = useTheme();
  const { visibleDay } = presentation;
  const fill = useAnimatedStyle(() => ({ opacity: visibleDay.value === day ? 1 : 0 }));
  return <View style={styles.dayPill}>
    {rest}
    <Animated.View testID={`day-active-${day}`} style={[styles.dayPill, styles.dayActive, { backgroundColor: theme.colors.primary }, fill]}>{active}</Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  container: { height: DATE_HEADER_HEIGHT },
  titleRow: { height: TITLE_ROW, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6, paddingHorizontal: 20 },
  titleBox: { flex: 1, height: 42, justifyContent: 'center' },
  titleLayer: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center' },
  // El área mide 44; el icono de 18 queda alineado con el margen de la página.
  calendar: { width: 44, height: 36, marginRight: -13, alignItems: 'center', justifyContent: 'center' },
  weekViewport: { height: WEEK_ROW, overflow: 'hidden' },
  weekLayer: { position: 'absolute', top: 0, left: 0, right: 0 },
  daysRow: { height: WEEK_ROW, flexDirection: 'row', paddingHorizontal: 20, gap: 4 },
  // La celda táctil ocupa los 60; la pastilla visible, 52.
  dayTouch: { flex: 1, paddingBottom: 8 },
  dayPill: { flex: 1, borderRadius: 16, alignItems: 'center', paddingTop: 6, gap: 1, overflow: 'hidden' },
  dayActive: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  dayNumber: { fontFamily: font.displaySmall, fontSize: 17, lineHeight: 20, fontVariant: ['tabular-nums'] },
  mark: { width: 4, height: 4, borderRadius: 2, marginTop: 1 },
});
