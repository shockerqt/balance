const path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict'), test = require('node:test');
const root = path.resolve(__dirname, '..'), local = Module.createRequire(path.join(root, 'package.json'));
const React = local('react'), renderer = local('react-test-renderer'), babel = local('@babel/core'), ts = local('typescript');
const dates = local('./src/lib/dates.ts'), { createLogNavigation } = local('./src/lib/log-navigation.ts');
global.IS_REACT_ACT_ENVIRONMENT = true;
const compiledFiles = new Map();
function compile(file, stubs) {
  const filename = path.join(root, 'src/components/meal', file);
  const compiled = compiledFiles.get(file) ?? babel.transformFileSync(filename, { babelrc: false, configFile: false, compact: false,
    presets: [['babel-preset-expo', {}]], caller: { name: 'metro', platform: 'android', isDev: false, isServer: false,
      bundler: 'metro', supportsStaticESM: true, supportsReactCompiler: true } }).code;
  compiledFiles.set(file, compiled);
  if (file.endsWith('.tsx')) assert.match(compiled, /react\/compiler-runtime/);
  const m = new Module(filename, module); m.filename = filename;
  m.require = name => { if (name in stubs) return stubs[name]; if (name.startsWith('@babel/runtime/') || name === 'react/compiler-runtime') return local(name); throw Error('Unexpected '+name); };
  m._compile(ts.transpileModule(compiled, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
  return m.exports;
}
function shared(initial) {
  let current = initial;
  return { pending: null, get value() { return current; }, set value(next) {
    if (next?.animation) { this.pending = next; next.owner = this; }
    else { current = next; this.pending = null; }
  } };
}
const flatten = value => Array.isArray(value) ? value.flatMap(flatten) : value ? [value] : [];
const style = node => Object.assign({}, ...flatten(node.props.style).map(s => s.read ? s.read() : s));
const text = node => [node.props.children].flat().join('');
// No style the header can animate may resize anything: only opacity and transform.
function assertNoAnimatedLayout(tree) {
  for (const node of tree.root.findAllByType('AnimatedView')) for (const s of flatten(node.props.style)) {
    if (s.read) for (const key of Object.keys(s.read())) assert.ok(['opacity', 'transform'].includes(key), `animated ${key}`);
  }
}
async function harness(initial = '2026-12-06', { staticMode = false, today = '2026-11-10', onPressToday, logged = new Set() } = {}) {
  const nav = createLogNavigation(initial), position = shared(dates.dateIdToEpochDay(initial)), interaction = shared(0);
  let tree, commits = 0, active = true, queued = [], animations = [], gestures = [], routes = [], reactions = [];
  const theme = { colors: { primary: '#00aa00', border: '#888888', surface: '#ffffff', background: '#fafafa', text: '#111111', textSecondary: '#444444', textMuted: '#666666', onPrimary: '#ffffff', barEmpty: '#dddddd' }, type: { label: {} } };
  const hooks = { logsDateStore: nav, useLogsDateRevision: () => React.useSyncExternalStore(nav.subscribe, nav.getRevision, nav.getRevision) };
  const reanimated = { __esModule: true, default: { View: 'AnimatedView', Text: 'Text', createAnimatedComponent: component => component },
    useSharedValue: initial => { const ref = React.useRef(null); return ref.current ??= shared(initial); },
    useAnimatedStyle: read => ({ read }), useDerivedValue: read => ({ get value() { return read(); } }),
    useAnimatedReaction: (read, react) => {
      const latest = React.useRef({ read, react }); latest.current = { read, react };
      React.useLayoutEffect(() => {
        const run = () => latest.current.react(latest.current.read()); reactions.push(run); run();
        return () => { reactions = reactions.filter(fn => fn !== run); };
      }, []);
    },
    interpolateColor: (value, input, output) => value === 0 ? output[0] : value === 1 ? output[1] : `blend:${value}`,
    cancelAnimation: value => { const p = value.pending; value.pending = null; p?.callback(false); },
    withTiming: (target, config, callback) => { const a = { animation: true, target, config, callback }; animations.push(a); return a; },
    runOnUI: fn => (...args) => fn(...args), runOnJS: fn => (...args) => queued.push(() => fn(...args)),
  };
  const gesturesModule = { GestureDetector: 'GestureDetector', Gesture: { Pan() {
    const g = { handlers: {} };
    for (const key of ['enabled', 'maxPointers', 'activeOffsetX', 'failOffsetY']) g[key] = () => g;
    for (const key of ['onBegin', 'onStart', 'onUpdate', 'onEnd', 'onFinalize']) g[key] = fn => { g.handlers[key] = fn; return g; };
    gestures.push(g); return g;
  } } };
  const common = { react: React, 'react/jsx-runtime': local('react/jsx-runtime'), 'react-native-reanimated': reanimated,
    'react-native-gesture-handler': gesturesModule, '@/hooks/use-logs-date': hooks, '@/lib/dates': { ...dates, todayId: () => today } };
  const swipe = compile('use-week-strip-swipe.ts', common);
  const { DateStripHeader } = compile('date-strip-header.tsx', { ...common,
    'react-native': { View: 'View', Text: 'Text', TouchableOpacity: 'Button', StyleSheet: { create: x => x } },
    'expo-router': { useRouter: () => ({ push: route => routes.push(route) }) }, '@/theme': { useTheme: () => theme, font: { displaySmall: 'Display' } },
    '@/components/ui': { Icon: 'Icon', Text: 'Text' }, '@/hooks/use-meal-store': { useMealDay: day => ({ foods: logged.has(day) ? [{}] : [] }) }, './use-week-strip-swipe': swipe, './date-swipe': { DateSwipe: 'DateSwipe' },
  });
  function Host() {
    const date = React.useSyncExternalStore(nav.subscribe, nav.get, nav.get);
    React.useLayoutEffect(() => { position.value = dates.dateIdToEpochDay(date); }, [date]);
    return React.createElement(React.Profiler, { id: 'header', onRender: () => commits++ }, React.createElement(DateStripHeader, {
      onPressToday, selectedDateId: date, onSelectDate: nav.set, onShiftDate: nav.shift, active,
      ...(staticMode ? {} : { pagerPosition: position, pagerInteraction: interaction }),
    }));
  }
  await renderer.act(async () => { tree = renderer.create(React.createElement(Host)); });
  const viewport = () => tree.root.findAll(n => n.type !== 'Button' && n.props.testID === 'week-viewport')[0];
  const resize = async width => renderer.act(async () => viewport().props.onLayout({ nativeEvent: { layout: { width } } }));
  if (!staticMode) await resize(400);
  const buttons = () => tree.root.findAllByType('Button');
  const day = date => buttons().find(b => b.props.testID === 'day-'+date);
  const pill = date => day(date).findAllByType('AnimatedView').find(n => n.props.testID === 'day-active-'+dates.dateIdToEpochDay(date));
  const marker = pill;
  const heading = label => tree.root.findAllByType('AnimatedView').find(n => n.props.testID?.startsWith('date-label-') && n.findAllByType('Text').some(t => text(t) === label));
  const title = () => buttons().find(b => b.props.testID === 'date-title');
  const weeks = () => tree.root.findAllByType('AnimatedView').filter(n => n.props.testID?.startsWith('week-layer-'));
  return { tree, nav, position, interaction, theme, title, routes, day, pill, marker, heading, weeks, viewport, style, resize,
    commits: () => commits,
    gesture: () => gestures.at(-1).handlers,
    async frames(values) { await renderer.act(async () => { for (const value of values) position.value = dates.dateIdToEpochDay(initial)+value; }); },
    async reactToPosition(value) { await renderer.act(async () => { position.value = dates.dateIdToEpochDay(initial)+value; for (const run of reactions) run(); }); },
    async moveContent(value) { await renderer.act(async () => { interaction.value = value; for (const run of reactions) run(); }); },
    async begin() { await renderer.act(async () => { const g = gestures.at(-1).handlers; g.onBegin(); g.onStart(); }); },
    async drag(x) { await renderer.act(async () => gestures.at(-1).handlers.onUpdate({ translationX: x })); },
    async end(x, velocity = 0, success = true) { await renderer.act(async () => gestures.at(-1).handlers.onEnd({ translationX: x, velocityX: velocity }, success)); },
    async finish() { await renderer.act(async () => { const a = animations.at(-1); a.owner.value = a.target; a.callback?.(true); }); },
    async flush() { await renderer.act(async () => { for (const f of queued.splice(0)) f(); }); },
    async jump(date) { await renderer.act(async () => nav.set(date)); },
    async blur() { active = false; await renderer.act(async () => tree.update(React.createElement(Host))); },
    async focus() { active = true; await renderer.act(async () => tree.update(React.createElement(Host))); },
    async close() { await renderer.act(async () => tree.unmount()); },
  };
}

test('title and marked day change once, at the middle of the page, without React commits or date writes', async () => {
  const h = await harness('2026-12-02');
  const shown = () => ['Miércoles · 2 dic', 'Jueves · 3 dic'].map(label => h.style(h.heading(label)).opacity);
  const marked = () => ['2026-12-02', '2026-12-03'].map(date => h.style(h.pill(date)).opacity);
  try {
    const baseline = h.commits();
    for (const [offset, expected] of [[0.1, [1, 0]], [0.49, [1, 0]], [0.5, [0, 1]], [0.9, [0, 1]], [0.3, [1, 0]]]) {
      await h.frames([offset]);
      assert.deepEqual(shown(), expected, `title at ${offset}`); assert.deepEqual(marked(), expected, `day at ${offset}`);
    }
    assert.equal(h.commits(), baseline); assert.equal(h.nav.get(), '2026-12-02');
    assert.equal(h.day('2026-12-02').props.accessibilityState.selected, true, 'the canonical day waits for the page to settle');
  } finally { await h.close(); }
});

test('Sunday to Monday and reverse reveal the actual adjacent weeks continuously, with no rebase jump', async () => {
  const h = await harness();
  const at = index => h.style(h.weeks()[index]).transform[0].translateX;
  try {
    assert.ok(h.day('2026-11-30')); assert.ok(h.day('2026-12-07'));
    const baseline = h.commits();
    await h.frames([-0.5]); assert.equal(at(1), 0, 'the strip rests while paging inside a week');
    await h.frames([0.5]);
    assert.equal(at(1), -200); assert.equal(at(2), 200);
    assert.equal(h.commits(), baseline);
    await h.jump('2026-12-07');
    assert.equal(at(1), 0);
    await h.frames([0.5]);
    assert.equal(at(0), -200); assert.equal(at(1), 200);
    assert.equal(h.nav.get(), '2026-12-07');
  } finally { await h.close(); }
});

test('week dragging follows the finger and browses without changing the diary until a day is tapped', async () => {
  const h = await harness('2026-12-02');
  try {
    const baseline = h.commits(), original = h.position.value;
    await h.begin(); await h.drag(-200);
    assert.equal(h.style(h.weeks()[1]).transform[0].translateX, -200);
    assert.equal(h.style(h.heading('Miércoles · 2 dic')).opacity, 1);
    assert.equal(h.style(h.heading('Miércoles · 9 dic')).opacity, 0);
    assert.equal(h.style(h.heading('Jueves · 3 dic')).opacity, 0);
    assert.equal(h.style(h.marker('2026-12-09')).opacity, 0);
    assert.equal(h.commits(), baseline); assert.equal(h.nav.getRevision(), 0);
    assert.equal(h.position.value, original, 'week preview never writes the content pager position');
    await h.end(-200); assert.equal(h.nav.getRevision(), 0);
    await h.finish(); await h.flush();
    assert.equal(h.nav.get(), '2026-12-02');
    assert.equal(h.nav.getRevision(), 0);
    assert.equal(h.style(h.weeks()[1]).transform[0].translateX, 0);
    assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-2026-12-09'));
    assert.equal(h.day('2026-12-09').props.accessibilityState.selected, false);
    await h.begin(); await h.drag(-220); await h.end(-220); await h.finish(); await h.flush();
    assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-2026-12-16'));
    await renderer.act(async () => h.day('2026-12-16').props.onPress());
    assert.equal(h.nav.get(), '2026-12-16');
    assert.equal(h.nav.getRevision(), 1);
    assert.equal(h.day('2026-12-16').props.accessibilityState.selected, true);
  } finally { await h.close(); }
});

test('short and cancelled week drags return; reversing browses the previous week without selecting a day', async () => {
  const h = await harness('2026-12-02');
  try {
    await h.begin(); await h.drag(-20); await h.end(-20); await h.finish(); await h.flush();
    assert.equal(h.nav.getRevision(), 0);
    await h.begin(); await h.drag(-240);
    await renderer.act(async () => h.gesture().onFinalize());
    await h.finish(); await h.flush(); assert.equal(h.nav.getRevision(), 0);
    await h.begin(); await h.drag(-200); await h.drag(200); await h.end(200); await h.finish(); await h.flush();
    assert.equal(h.nav.get(), '2026-12-02');
    assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-2026-11-25'));
    await h.jump('2026-12-03');
    assert.equal(h.day('2026-12-03').props.accessibilityState.selected, true);
    assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-2026-12-03'));
  } finally { await h.close(); }
});

test('calendar commands, away/back revisions, resize, blur and new gestures invalidate queued weekly completions', async () => {
  for (const invalidation of ['calendar', 'away-back', 'resize', 'blur', 'new-gesture', 'content-gesture', 'unmount']) {
    const h = await harness('2026-12-02'); let closed = false;
    try {
      await h.begin(); await h.drag(-220); await h.end(-220); await h.finish();
      if (invalidation === 'calendar') await h.jump('2040-01-01');
      if (invalidation === 'away-back') { await h.jump('2040-01-01'); await h.jump('2026-12-02'); }
      if (invalidation === 'resize') await h.resize(500);
      if (invalidation === 'blur') { await h.blur(); await h.focus(); }
      if (invalidation === 'new-gesture') await h.begin();
      if (invalidation === 'content-gesture') { await h.moveContent(1); await h.moveContent(0); }
      if (invalidation === 'unmount') { await h.close(); closed = true; }
      const expected = h.nav.get(), revision = h.nav.getRevision();
      await h.flush(); assert.equal(h.nav.get(), expected, invalidation); assert.equal(h.nav.getRevision(), revision, invalidation);
    } finally { if (!closed) await h.close(); }
  }
});

test('week gestures cannot override a moving content pager; taps, arrows and calendar remain direct commands', async () => {
  const h = await harness('2026-12-02');
  try {
    h.interaction.value = 1;
    await h.begin(); await h.drag(-220); await h.end(-220); await h.flush();
    assert.equal(h.nav.getRevision(), 0);
    h.interaction.value = 0;
    await renderer.act(async () => h.day('2026-12-05').props.onPress());
    assert.equal(h.nav.get(), '2026-12-05');
    const title = h.tree.root.findAll(n => n.props.accessibilityRole === 'adjustable')[0];
    await renderer.act(async () => title.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }));
    assert.equal(h.nav.get(), '2026-12-06');
    await renderer.act(async () => title.props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }));
    assert.equal(h.nav.get(), '2026-11-10');
    await renderer.act(async () => h.nav.set('2026-12-06'));
    await renderer.act(async () => h.tree.root.findAllByType('Button').find(b => b.props.accessibilityLabel === 'Elegir fecha').props.onPress());
    assert.deepEqual(h.routes, ['/date-picker']);
    assert.equal(h.tree.root.findAllByType('AnimatedView').filter(n => n.props.testID?.startsWith('date-label-')).length, 15);
    assert.equal(h.weeks().length, 3);
    assert.equal(h.weeks().filter(w => !w.props.accessibilityElementsHidden).length, 1);
  } finally { await h.close(); }
});

test('a new week drag interrupts the pending animation from its current progress and invalidates its old completion', async () => {
  const h = await harness('2026-12-02');
  try {
    await h.begin(); await h.drag(-200); await h.end(-200);
    const baseline = h.commits();
    await h.begin();
    assert.equal(h.style(h.weeks()[1]).transform[0].translateX, -200);
    await h.drag(400);
    assert.equal(h.style(h.weeks()[1]).transform[0].translateX, 200);
    assert.equal(h.commits(), baseline);
    await h.end(400); await h.finish(); await h.flush();
    assert.equal(h.nav.get(), '2026-12-02'); assert.equal(h.nav.getRevision(), 0);
    assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-2026-11-25'));
  } finally { await h.close(); }
});

test('consumers without a pager retain a selected pill and discrete weekly navigation', async () => {
  const h = await harness('2026-12-02', { staticMode: true });
  try {
    assert.equal(h.tree.root.findByType('DateSwipe').props.days, 7);
    assert.equal(h.tree.root.findAllByType('AnimatedView').filter(n => n.props.testID?.startsWith('date-label-')).length, 0);
    assert.equal(h.day('2026-12-02').props.accessibilityState.selected, true);
    await renderer.act(async () => h.day('2026-12-04').props.onPress());
    assert.equal(h.nav.get(), '2026-12-04');
  } finally { await h.close(); }
});

test('the header has a constant 108 dp height, one title layer, one calendar and nothing that animates layout', async () => {
  for (const staticMode of [false, true]) {
    const h = await harness('2026-12-02', { staticMode });
    try {
      const container = h.tree.root.findAllByType('View')[0], row = container.findAllByType('View').find(n => style(n).height === 48);
      assert.equal(style(container).height, 108); assert.ok(row);
      assert.equal(h.style(h.viewport()).height, 60);
      assert.equal(h.tree.root.findAllByType('Button').filter(n => n.props.accessibilityLabel === 'Elegir fecha').length, 1);
      assert.equal(h.tree.root.findAll(n => n.props.accessibilityRole === 'adjustable').length, 1);
      assert.equal(h.title().findAllByType('Text').length, staticMode ? 1 : 15);
      for (const label of h.title().findAllByType('Text')) { assert.equal(label.props.variant, 'dayTitle'); assert.equal(label.props.maxFontSizeMultiplier, 1.3); }
      assertNoAnimatedLayout(h.tree);
      if (staticMode) continue;
      await h.frames([0.5]); assertNoAnimatedLayout(h.tree);
      await h.frames([0]); await h.begin(); await h.drag(-120); assertNoAnimatedLayout(h.tree);
      await renderer.act(async () => h.gesture().onFinalize()); await h.finish(); await h.flush();
    } finally { await h.close(); }
  }
});

test('day cells are 60 dp targets with a borderless 52 dp pill; only logged days carry a dot', async () => {
  const logged = new Set(['2026-12-02', '2026-12-03']);
  const h = await harness('2026-12-02', { logged });
  try {
    const days = h.tree.root.findAllByType('Button').filter(n => n.props.testID?.startsWith('day-'));
    assert.equal(days.length, 21);
    for (const button of days) {
      assert.equal(style(button).flex, 1); assert.equal(style(button).paddingBottom, 8);
      const pill = button.findAllByType('View')[0];
      assert.equal(style(pill).borderRadius, 16); assert.equal(style(pill).borderWidth, undefined); assert.equal(style(pill).backgroundColor, undefined);
      assert.ok(button.findAllByType('Text').every(n => n.props.maxFontSizeMultiplier === 1.08));
      const dots = button.findAllByType('View').filter(n => style(n).width === 4);
      assert.equal(dots.length, 2);
      assert.equal(dots.every(n => Boolean(style(n).backgroundColor)), logged.has(button.props.testID.slice(4)));
    }
    assert.match(h.day('2026-12-03').props.accessibilityLabel, /Jueves 3 de diciembre, con registros/);
  } finally { await h.close(); }
});

test('paging inside one page half gives every header style an unchanged result', async () => {
  const h = await harness('2026-12-02');
  const snapshot = () => JSON.stringify(h.tree.root.findAllByType('AnimatedView').map(n => flatten(n.props.style).filter(s => s.read).map(s => s.read())));
  try {
    await h.frames([0]); const rest = snapshot();
    for (const offset of [0.05, 0.2, 0.49, -0.2, -0.49]) { await h.frames([offset]); assert.equal(snapshot(), rest, `offset ${offset}`); }
    await h.frames([0.6]); const next = snapshot(); assert.notEqual(next, rest);
    await h.frames([0.95]); assert.equal(snapshot(), next);
  } finally { await h.close(); }
});

test('exactly one day is selected and adjacent weeks stay out of accessibility', async () => {
  const h = await harness('2026-12-02');
  try {
    const days = h.tree.root.findAllByType('Button').filter(n => n.props.testID?.startsWith('day-'));
    assert.equal(new Set(days.map(n => n.props.testID)).size, 21);
    assert.equal(days.filter(n => n.props.accessibilityState.selected).length, 1);
    const exposed = days.filter(n => {
      for (let parent = n.parent; parent; parent = parent.parent) if (parent.props.accessibilityElementsHidden) return false;
      return true;
    });
    assert.equal(exposed.length, 7); assert.ok(exposed.every(n => n.props.accessibilityRole === 'button'));
    await renderer.act(async () => h.day('2026-12-03').props.onPress());
    assert.equal(h.nav.getRevision(), 1); assert.equal(h.day('2026-12-03').props.accessibilityState.selected, true);
  } finally { await h.close(); }
});


test('bounded header windows follow chained pager travel without confirming dates', async () => {
  const initial = '2026-12-28', h = await harness(initial);
  try {
    await h.moveContent(1);
    for (const offset of [...Array.from({ length: 30 }, (_, i) => i + 1), ...Array.from({ length: 60 }, (_, i) => 29 - i)]) {
      await h.reactToPosition(offset); await h.flush();
      const date = dates.shiftDateId(initial, offset);
      const labels = h.tree.root.findAllByType('AnimatedView').filter(n => n.props.testID?.startsWith('date-label-'));
      assert.equal(labels.length, 15);
      assert.equal(h.style(labels.find(n => n.props.testID === 'date-label-'+date)).opacity, 1);
      const week = h.weeks().find(n => h.style(n).transform[0].translateX === 0);
      assert.ok(week, 'a rendered week remains in the viewport');
      assert.ok(week.findAllByType('Button').some(n => n.props.testID === 'day-'+date));
      assert.equal(h.weeks().length, 3);
      assert.equal(h.nav.get(), initial); assert.equal(h.nav.getRevision(), 0);
    }
    const commits = h.commits();
    for (const offset of [-30.1, -30.2, -30.5]) { await h.reactToPosition(offset); await h.flush(); }
    assert.equal(h.commits(), commits, 'fractional frames within headroom do not commit React');
    const labels = h.tree.root.findAllByType('AnimatedView');
    assert.equal(h.style(labels.find(n => n.props.testID === 'date-label-'+dates.shiftDateId(initial, -30))).opacity, 1);
  } finally { await h.close(); }
});

test('queued visual window updates use current position and reject external jumps, blur and unmount', async () => {
  const h = await harness('2026-12-28');
  try {
    await h.reactToPosition(4);
    await h.frames([20]); await h.flush();
    assert.ok(h.day('2027-01-17'));
    await h.reactToPosition(24);
    await h.jump('2025-02-03'); await h.flush();
    assert.ok(h.day('2025-02-03')); assert.equal(h.nav.getRevision(), 1);
    await h.jump('2026-12-28'); await h.flush();
    assert.ok(h.day('2026-12-28'), 'returning to an earlier canonical date does not revive its old visual anchor');
    const commits = h.commits();
    await h.reactToPosition(8); await h.blur(); await h.flush();
    assert.equal(h.commits(), commits + 1, 'blur rejects the queued reanchor');
    await h.focus(); await h.reactToPosition(12); await h.close(); await h.flush();
  } finally { if (h.tree.toJSON() !== null) await h.close(); }
});

test('the title goes to today from another day; on today it asks for the top and restores the current week', async () => {
  const today = '2026-12-02';
  for (const staticMode of [false, true]) {
    let tops = 0;
    const h = await harness('2026-12-09', { staticMode, today, onPressToday: () => tops++ });
    const actions = () => h.title().props.accessibilityActions.filter(a => a.name === 'activate').map(a => a.label);
    const activate = () => renderer.act(async () => h.title().props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }));
    try {
      assert.deepEqual(actions(), ['Volver a hoy']);
      await renderer.act(async () => h.title().props.onPress());
      assert.equal(h.nav.get(), today); assert.equal(tops, 0);
      assert.deepEqual(actions(), ['Subir al inicio']); assert.equal(h.title().props.disabled, false);
      if (!staticMode) {
        await h.begin(); await h.drag(-220); await h.end(-220); await h.finish(); await h.flush();
        assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-2026-12-09'));
      }
      await renderer.act(async () => h.title().props.onPress());
      assert.equal(tops, 1); assert.equal(h.nav.getRevision(), 1);
      if (!staticMode) assert.ok(h.weeks()[1].findAllByType('Button').some(n => n.props.testID === 'day-'+today), 'back to the current week');
      await activate(); assert.equal(tops, 2);
    } finally { await h.close(); }
  }
});

test('without a top command the title is inert on today', async () => {
  const h = await harness('2026-12-02', { today: '2026-12-02' });
  try {
    assert.equal(h.title().props.disabled, true);
    assert.ok(!h.title().props.accessibilityActions.some(a => a.name === 'activate'));
    assert.match(h.title().props.accessibilityLabel, /^Hoy, miércoles 2 de diciembre$/);
  } finally { await h.close(); }
});

test('dates from another year show it in the title', async () => {
  const h = await harness('2025-12-02');
  try { assert.ok(h.heading('Martes · 2 dic 2025')); assert.match(h.title().props.accessibilityLabel, /2 de diciembre de 2025/); }
  finally { await h.close(); }
});
