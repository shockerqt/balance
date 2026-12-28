const path = require('node:path'), fs = require('node:fs'), Module = require('node:module');
const assert = require('node:assert/strict'), test = require('node:test');
const root = path.resolve(__dirname, '..'), local = Module.createRequire(path.join(root, 'package.json'));
const ts = local('typescript'), React = local('react'), renderer = local('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;
let fontScale = 1;
const host = name => props => React.createElement(name, props, props.children);
function load(reduced = false) {
  const file = path.join(root, 'src/components/meal/meal-group-feed.tsx');
  const m = new Module(file, module); m.filename = file;
  const stubs = { react: React, 'react/jsx-runtime': local('react/jsx-runtime'),
    'react-native': { PixelRatio: { getFontScale: () => fontScale }, ScrollView: host('ScrollView'), TouchableOpacity: host('Touch'), View: host('View') },
    '@legendapp/list/reanimated': { AnimatedLegendList: props => React.createElement('List', props, props.ListHeaderComponent, props.data.map((item, index) => React.createElement(React.Fragment, { key: item.key }, props.renderItem({ item, index })))) },
    'react-native-reanimated': { useReducedMotion: () => reduced },
    '@/lib/diary-clipboard': local('./src/lib/diary-clipboard.ts'),
    '@/lib/meal-groups': local('./src/lib/meal-groups.ts'),
    '@/lib/nutrition': local('./src/lib/nutrition.ts'),
    '@/theme': { font: {}, makeStyles: () => () => ({}) },
    '@/components/ui': { Icon: host('Icon'), Text: host('Text') } };
  m.require = n => { if (n in stubs) return stubs[n]; throw Error('Unexpected ' + n); };
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports.MealGroupFeed;
}
const item = (id, time = '08:00') => ({ id, name: id, portion: '100 g', time, calories: 100, protein: 5, carbs: 10, fat: 2 });
async function harness({ reduced = false, foods = [item('a')], initialOffset, current = true } = {}) {
  let tree, props = { foods, initialOffset }; const calls = [], saved = [], ref = React.createRef(), native = { scroll: initialOffset ?? 0 };
  const scrollOffset = { value: native.scroll }, maxOffset = { value: 0 }, state = { current };
  const Feed = load(reduced), stable = { onOffsetChange: value => saved.push(value), isCurrentDay: () => state.current };
  const element = () => React.createElement(Feed, { ...props, ...stable, ref, empty: React.createElement('Empty'), summary: React.createElement('Summary'),
    scrollOffset, maxOffset, onAddAtHour() {}, onSelectFood() {} });
  await renderer.act(async () => { tree = renderer.create(element()); });
  const list = () => tree.root.findByType('List');
  list().props.ref({ scrollToOffset: options => { calls.push(options); native.scroll = options.offset; }, getState: () => native });
  return { tree, list, calls, saved, ref, scrollOffset, maxOffset, state,
    async size(content, viewport = 800) { await renderer.act(async () => {
      list().props.onLayout({ nativeEvent: { layout: { height: viewport } } }); list().props.onContentSizeChange(400, content);
    }); },
    async load() { await renderer.act(async () => list().props.onLoad()); },
    async scroll(y) { native.scroll = y; scrollOffset.value = y; await renderer.act(async () => list().props.onScroll({ nativeEvent: { contentOffset: { y } } })); },
    async update(next) { props = { ...props, ...next }; await renderer.act(async () => tree.update(element())); },
    async close() { await renderer.act(async () => tree.unmount()); } };
}
test('the summary is the first list element; there is no snap, runway or measured React state', async () => {
  const h = await harness(); try {
    assert.equal(h.list().findAllByType('Summary').length, 1);
    const before = h.list().props;
    await h.size(850); await h.load();
    assert.equal(h.list().props, before, 'measuring does not render the feed');
    assert.equal(h.maxOffset.value, 50);
    assert.deepEqual(before.contentContainerStyle, { paddingBottom: 16 });
    for (const prop of ['scrollEnabled', 'onScrollEndDrag', 'onMomentumScrollEnd']) assert.equal(before[prop], undefined);
    assert.equal(before.sharedValues.scrollOffset, h.scrollOffset);
    await h.scroll(40); assert.equal(h.calls.length, 0);
  } finally { await h.close(); }
});
test('positions are saved only once the list has loaded', async () => {
  const h = await harness({ initialOffset: 640 }); try {
    assert.equal(h.list().props.initialScrollOffset, 640);
    await h.scroll(0); assert.deepEqual(h.saved, [], 'an unmeasured page cannot erase the position');
    await h.size(3000); await h.load();
    await h.scroll(700); await h.scroll(-5); assert.deepEqual(h.saved, [640, 700, 0]);
  } finally { await h.close(); }
});
test('a restored day is placed once, after onLoad and with its real extent', async () => {
  const h = await harness({ initialOffset: 640 }); try {
    await h.size(700); assert.equal(h.calls.length, 0); // smaller than the viewport
    await h.size(3000); await h.load();
    assert.deepEqual(h.calls, [{ offset: 640, animated: false }]); assert.equal(h.scrollOffset.value, 640);
    await h.size(3100); assert.equal(h.calls.length, 1);
  } finally { await h.close(); }
});
test('loading before the list is measured does not cancel the restoration', async () => {
  const h = await harness({ initialOffset: 640 }); try {
    await h.load(); await renderer.act(async () => h.ref.current.settleScroll());
    await renderer.act(async () => h.list().props.onLayout({ nativeEvent: { layout: { height: 800 } } }));
    assert.equal(h.calls.length, 0, 'the content size is still unknown');
    await renderer.act(async () => h.list().props.onContentSizeChange(400, 3000));
    assert.deepEqual(h.calls, [{ offset: 640, animated: false }]); assert.deepEqual(h.saved, [640]);
  } finally { await h.close(); }
});
test('a day that now fits returns to the top once and later growth does not move it', async () => {
  const h = await harness({ initialOffset: 900 }); try {
    await h.size(700); await h.load();
    assert.deepEqual(h.calls, [{ offset: 0, animated: false }]); assert.equal(h.scrollOffset.value, 0); assert.equal(h.saved.at(-1), 0);
    await h.size(1300); assert.equal(h.calls.length, 1);
  } finally { await h.close(); }
});
test('a retained page that shrank off screen is corrected when its day becomes current', async () => {
  const h = await harness({ current: false }); try {
    await h.size(3000); await h.load(); await h.scroll(1500);
    await h.size(1200); assert.equal(h.calls.length, 0, 'not while another day is current');
    h.state.current = true; await renderer.act(async () => h.ref.current.settleScroll());
    assert.deepEqual(h.calls, [{ offset: 400, animated: false }]);
    await renderer.act(async () => h.ref.current.settleScroll()); assert.equal(h.calls.length, 1);
  } finally { await h.close(); }
});
test('an emptied day forgets its position and refilling it does not replay the initial offset', async () => {
  const h = await harness({ initialOffset: 640 }); try {
    await h.size(3000); await h.load();
    await h.update({ foods: [] });
    assert.equal(h.list().props.initialScrollOffset, undefined); assert.equal(h.saved.at(-1), 0);
    await h.update({ foods: [item('b')] }); assert.equal(h.list().props.initialScrollOffset, undefined);
  } finally { await h.close(); }
  const empty = await harness({ foods: [], initialOffset: 640 });
  try {
    assert.equal(empty.list().props.initialScrollOffset, undefined);
    await empty.update({ foods: [item('b')] }); await empty.size(3000); await empty.load();
    assert.equal(empty.calls.length, 0);
  } finally { await empty.close(); }
});
test('with large text a position beyond the estimated length waits for the hours to be measured', async () => {
  fontScale = 1.6; const h = await harness({ initialOffset: 1500 }); try {
    await h.size(1800); await h.load(); await h.scroll(1000);
    assert.deepEqual(h.calls, [{ offset: 1000, animated: false }]); assert.deepEqual(h.saved, [], 'the saved position survives');
    await h.size(2600); assert.deepEqual(h.calls.at(-1), { offset: 1500, animated: false }); assert.deepEqual(h.saved, [1500]);
    const settled = h.calls.length; await h.size(2700); assert.equal(h.calls.length, settled);
  } finally { fontScale = 1; await h.close(); }
});
test('moving a food into another hour tells the list to review its heights', async () => {
  const h = await harness({ foods: [item('a'), item('b', '13:00')] }); try {
    const before = h.list().props.extraData;
    await h.update({ foods: [item('a'), item('b', '13:00'), item('c', '13:00')] });
    assert.notEqual(h.list().props.extraData, before);
  } finally { await h.close(); }
});
test('a drag before the list settles wins over the saved position', async () => {
  const h = await harness({ initialOffset: 640 }); try {
    await renderer.act(async () => h.list().props.onScrollBeginDrag());
    await h.size(3000); await h.load(); assert.equal(h.calls.length, 0);
  } finally { await h.close(); }
});
test('a neighbour page also recovers its position while another day is current', async () => {
  const h = await harness({ initialOffset: 640, current: false }); try {
    await h.size(3000); await h.load(); assert.deepEqual(h.calls, [{ offset: 640, animated: false }]);
  } finally { await h.close(); }
});
test('scrolling to the top stores zero and honours reduced motion', async () => {
  for (const reduced of [false, true]) {
    const h = await harness({ reduced }); try {
      await renderer.act(async () => h.ref.current.scrollToTop());
      assert.equal(h.saved.at(-1), 0); assert.deepEqual(h.calls, [{ offset: 0, animated: !reduced }]);
    } finally { await h.close(); }
  }
});
test('hour heights are exact with normal text and measured with large text', async () => {
  const h = await harness({ foods: [item('a'), item('b'), item('c', '13:00')] }); try {
    const { data, getFixedItemSize } = h.list().props;
    assert.deepEqual(data.map(group => getFixedItemSize(group)), [16 + 40 + 120 + 2, 16 + 40 + 60 + 2]);
    fontScale = 1.6; assert.equal(getFixedItemSize(data[0]), undefined);
  } finally { fontScale = 1; await h.close(); }
});
test('legacy preferences accept missing macros; malformed macros reject document', () => {
  const { isUserPreferencesDoc } = local('./src/services/sync/types.ts');
  const doc = { id: 'guest', preferences: {}, updatedAt: 1, _deleted: false };
  assert.equal(isUserPreferencesDoc(doc), true);
  assert.equal(isUserPreferencesDoc({ ...doc, preferences: { diaryMacrosEnabled: true } }), true);
  assert.equal(isUserPreferencesDoc({ ...doc, preferences: { diaryMacrosEnabled: 'true' } }), false);
});

test('macro mode shows monochrome totals for group and row, exposes TalkBack labels and preserves press', async () => {
  const Feed = load(), food = { id: 'a', name: 'Avena', portion: '100 g', time: '08:00', calories: 100, protein: 5, carbs: 10, fat: 2 };
  let tree, selected;
  const props = { foods: [food], empty: React.createElement('Empty'), onAddAtHour() {}, onSelectFood: f => { selected = f; } };
  try {
    await renderer.act(async () => { tree = renderer.create(React.createElement(Feed, props)); });
    assert.ok(tree.root.findAllByType('Touch').every(n => !n.props.accessibilityLabel.includes('P 5')));
    await renderer.act(async () => tree.update(React.createElement(Feed, { ...props, showMacros: true })));
    const labels = tree.root.findAllByType('Touch').map(n => n.props.accessibilityLabel);
    assert.equal(labels.filter(v => v.includes('P 5 · C 10 · G 2')).length, 2);
    const macroTexts = tree.root.findAllByType('Text').filter(n => { const text = [n.props.children].flat().join(''); return text.includes('P 5 · C 10 · G 2') || text.includes('100 g · 5P · 10C · 2G'); });
    assert.equal(macroTexts.length, 2);
    const row = tree.root.findAllByType('Touch').find(n => n.props.accessibilityLabel.startsWith('Avena'));
    assert.equal(row.findAllByType('Text').length, 3, 'name, one combined detail, and calories'); assert.ok(macroTexts.every(n => n.props.tone === 'secondary' && !n.props.style?.color));
    await renderer.act(async () => tree.root.findAllByType('Touch').find(n => n.props.accessibilityLabel.startsWith('Avena')).props.onPress());
    assert.equal(selected.id, 'a');
  } finally { if (tree) await renderer.act(async () => tree.unmount()); }
});
function loadFile(relative, stubs) {
  const file = path.join(root, relative), m = new Module(file, module); m.filename = file;
  m.require = n => { if (n in stubs) return stubs[n]; throw Error('Unexpected ' + n); };
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return m.exports;
}
test('Settings starts Simple, toggles canonical preferences, persists, rehydrates and accepts sync', async () => {
  let cache = null, callbacks; const pushed = [];
  const types = local('./src/services/sync/types.ts');
  const preferences = loadFile('src/hooks/use-preferences-store.tsx', {
    react: React, 'react/jsx-runtime': local('react/jsx-runtime'),
    '@/lib/day-targets': local('./src/lib/day-targets.ts'),
    '@/services/config': { API_BASE_URL: 'https://example.test/api' },
    '@/services/auth/session-state': { authDataNamespace: () => 'user' },
    '@/hooks/use-auth': { useAuth: () => ({ user: null }) },
    '@/services/storage': { storage: { getItem: async () => cache, setItem: async (_key, value) => { cache = value; }, isDurableItem: () => true } },
    '@/services/sync/types': types,
    '@/services/sync/sync-client': { collectionStorageKey: () => 'prefs', syncClient: {
      invalidateCollectionCheckpoint: async () => {}, reportLocalPersistenceError() {},
      registerCollection: (_name, handlers) => { callbacks = handlers; return () => {}; },
      setCollectionEnabled() {}, enqueue: async (...args) => { pushed.push(args); },
    } },
  });
  const settings = loadFile('src/app/settings.tsx', {
    react: React, 'react/jsx-runtime': local('react/jsx-runtime'),
    'react-native': Object.fromEntries(['Alert','Modal','Pressable','ScrollView','Switch','TouchableOpacity','View'].map(n => [n, host(n)])),
    'expo-router': { Stack: { Screen: host('StackScreen') }, useRouter: () => ({}) },
    '@/components/ui': Object.fromEntries(['Button','Icon','Input','Screen','Text'].map(n => [n, host(n)])),
    '@/hooks/use-auth': { useAuth: () => ({ isGuest: true }) },
    '@/dev/react-native-spike-gate': { reactNativeSpikeEnabled: false },
    '@/hooks/use-preferences-store': preferences,
    '@/theme': { makeStyles: () => () => ({}), useTheme: () => ({ colors: {}, space: {} }), useThemeControls: () => ({ preference: { appearance: 'system' }, ready: true }) },
    '@/components/updates/update-information': { UpdateInformation: host('Updates') },
  }).default;
  let tree;
  const mount = async () => { await renderer.act(async () => { tree = renderer.create(React.createElement(preferences.PreferencesProvider, null, React.createElement(settings))); }); };
  const toggle = () => tree.root.findAllByType('Switch').find(n => n.props.accessibilityLabel === 'Mostrar macros en el diario');
  try {
    await mount(); assert.equal(toggle().props.value, false); assert.equal(toggle().props.disabled, false);
    assert.ok(tree.root.findAllByType('Text').some(n => n.props.children === 'Simple'));
    await renderer.act(async () => toggle().props.onValueChange(true));
    assert.equal(toggle().props.value, true); assert.equal(JSON.parse(cache)[0].preferences.diaryMacrosEnabled, true);
    assert.equal(pushed.at(-1)[0], 'userPreferences'); assert.equal(pushed.at(-1)[1].preferences.diaryMacrosEnabled, true);
    await renderer.act(async () => tree.unmount()); await mount(); assert.equal(toggle().props.value, true);
    await renderer.act(async () => callbacks.onDocuments([{ id: 'guest', preferences: { diaryMacrosEnabled: false }, updatedAt: Date.now() + 100, _deleted: false }]));
    assert.equal(toggle().props.value, false);
  } finally { if (tree) await renderer.act(async () => tree.unmount()); }
});
