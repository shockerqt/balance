import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiaryTray,
  carrySelectionOnNavigate,
  clampQuarterMinutes,
  formatHour,
  formatMinutes,
  isNoOpMoveOriginHour,
  parseMinutes,
  periodLabel,
  prepareSelectionMove,
  QUICK_HOURS,
  shouldRestoreSelectionOnReturn,
  trayOriginHours,
  trayPrimaryCtaLabel,
  traySummaryLabel,
  trayTotalCalories,
} from '../src/lib/diary-clipboard.ts';
import { chileTimeString, epochForChileDateTime, toDateId } from '../src/lib/dates.ts';

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const makeDoc = (id, day, time, updatedAt) => ({
  id,
  name: 'Avena con leche',
  consumedAt: epochForChileDateTime(day, time),
  updatedAt,
  _deleted: false,
  nutrition: { calories: 310, protein: 14, carbs: 48, fat: 7 },
  quantity: 1,
  unit: 'taza',
});

const ENTRIES = [
  { id: uuid(1), name: 'Avena con leche', calories: 310, hour: '07:30' },
  { id: uuid(2), name: 'Plátano', calories: 105, hour: '07:30' },
];

test('carrySelectionOnNavigate creates implicit copy tray and restores on return before drop', () => {
  assert.equal(carrySelectionOnNavigate('2026-11-12', '2026-11-12', [uuid(1)], { [uuid(1)]: 10 }, [ENTRIES[0]]), null);
  const tray = carrySelectionOnNavigate('2026-11-12', '2026-11-13', [uuid(1), uuid(2)], { [uuid(1)]: 10, [uuid(2)]: 11 }, ENTRIES);
  assert.ok(tray);
  assert.equal(tray.mode, 'copy');
  assert.equal(tray.explicit, false);
  assert.equal(shouldRestoreSelectionOnReturn(tray, '2026-11-12'), true);
  assert.equal(shouldRestoreSelectionOnReturn(tray, '2026-11-14'), false);
  assert.equal(shouldRestoreSelectionOnReturn({ ...tray, explicit: true }, '2026-11-12'), false);
});

test('tray summary, total calories, CTA labels, and no-op move origin detection', () => {
  assert.equal(traySummaryLabel([ENTRIES[0]]), 'Avena con leche');
  assert.equal(traySummaryLabel(ENTRIES), 'Avena con leche +1');
  assert.equal(trayTotalCalories(ENTRIES), 415);
  assert.deepEqual(trayOriginHours(ENTRIES), ['07:30']);

  const singleTray = buildDiaryTray('copy', '2026-11-12', [uuid(1), uuid(2)], { [uuid(1)]: 10, [uuid(2)]: 11 }, ENTRIES, true);
  assert.equal(trayPrimaryCtaLabel(singleTray, '2026-11-12'), 'Hora exacta');
  assert.equal(trayPrimaryCtaLabel(singleTray, '2026-11-13'), 'Pegar 07:30');
  assert.equal(trayPrimaryCtaLabel({ ...singleTray, mode: 'move' }, '2026-11-13'), 'Mover 07:30');
  assert.equal(isNoOpMoveOriginHour({ ...singleTray, mode: 'move' }, '2026-11-12', '07:30'), true);
  assert.equal(isNoOpMoveOriginHour({ ...singleTray, mode: 'move' }, '2026-11-12', '13:00'), false);
  assert.equal(isNoOpMoveOriginHour({ ...singleTray, mode: 'move' }, '2026-11-13', '07:30'), false);
  assert.equal(isNoOpMoveOriginHour(singleTray, '2026-11-12', '07:30'), false);

  const multiTray = buildDiaryTray(
    'copy',
    '2026-11-12',
    [uuid(1), uuid(3)],
    { [uuid(1)]: 10, [uuid(3)]: 12 },
    [ENTRIES[0], { id: uuid(3), name: 'Pollo', calories: 620, hour: '13:00' }],
    true,
  );
  assert.equal(trayPrimaryCtaLabel(multiTray, '2026-11-13'), 'Pegar en sus horas');
  assert.equal(trayPrimaryCtaLabel({ ...multiTray, mode: 'move' }, '2026-11-13'), 'Mover a sus horas');
});

test('vernier minute clamping, parsing, formatting, and quick hours', () => {
  assert.equal(QUICK_HOURS.length, 16);
  assert.equal(formatHour(QUICK_HOURS[0]), '07:00');
  assert.equal(formatHour(QUICK_HOURS[15]), '22:00');
  assert.equal(clampQuarterMinutes(-30), 0);
  assert.equal(clampQuarterMinutes(1500), 23 * 60 + 45);
  assert.equal(clampQuarterMinutes(458), 465);
  assert.equal(parseMinutes('07:30'), 450);
  assert.equal(formatMinutes(450), '07:30');
  assert.equal(periodLabel(8), 'Mañana');
  assert.equal(periodLabel(14), 'Tarde');
  assert.equal(periodLabel(21), 'Noche');
});

test('prepareSelectionMove preserves IDs, handles cross-day/same-day, and rejects stale revisions or DST holes', () => {
  const docs = [
    makeDoc(uuid(11), '2026-11-12', '08:15', 1011),
    makeDoc(uuid(12), '2026-11-12', '19:40', 1012),
  ];

  // Cross-day preserving original hours
  const movedOriginal = prepareSelectionMove(
    { sourceDate: '2026-11-12', ids: [uuid(11), uuid(12)], revisions: { [uuid(11)]: 1011, [uuid(12)]: 1012 }, destinationDate: '2026-11-14' },
    docs,
    5000,
  );
  assert.deepEqual(movedOriginal.map((d) => d.id), [uuid(11), uuid(12)]);
  assert.ok(movedOriginal.every((d) => toDateId(new Date(d.consumedAt)) === '2026-11-14' && d._deleted === false));
  assert.deepEqual(movedOriginal.map((d) => chileTimeString(d.consumedAt)), ['08:15', '19:40']);
  assert.ok(movedOriginal.every((d) => d.updatedAt === 5000));

  // Same-day at explicit hour
  const movedSameDay = prepareSelectionMove(
    { sourceDate: '2026-11-12', ids: [uuid(11)], revisions: { [uuid(11)]: 1011 }, destinationDate: '2026-11-12', time: '14:30' },
    docs,
    6000,
  );
  assert.equal(chileTimeString(movedSameDay[0].consumedAt), '14:30');
  assert.equal(movedSameDay[0].id, uuid(11));

  // Stale revision rejected
  assert.throws(
    () =>
      prepareSelectionMove(
        { sourceDate: '2026-11-12', ids: [uuid(11)], revisions: { [uuid(11)]: 9999 }, destinationDate: '2026-11-14' },
        docs,
        7000,
      ),
    /cambiaron/,
  );

  // Chilean DST spring-forward gap (2026-09-06 00:30 does not exist in America/Santiago)
  assert.throws(
    () =>
      prepareSelectionMove(
        { sourceDate: '2026-11-12', ids: [uuid(11)], revisions: { [uuid(11)]: 1011 }, destinationDate: '2026-09-06', time: '00:30' },
        docs,
        7000,
      ),
    /Chile/,
  );
});
