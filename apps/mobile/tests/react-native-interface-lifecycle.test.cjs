const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const root = path.resolve(__dirname, '..');
const local = Module.createRequire(path.join(root, 'package.json'));
const ts = local('typescript'), React = local('react'), renderer = local('react-test-renderer');
const dates = local('./src/lib/dates.ts');
const { createFoodEntry } = local('./src/components/meal/native/food-entry-contract.ts');
global.IS_REACT_ACT_ENVIRONMENT = true;
const date = '2026-10-18';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const template = { id: uuid(2), name: 'Avena', isOfficial: false, updatedAt: 10, _deleted: false,
  details: { schemaVersion: 2, canonicalUnit: 'g', nutritionPer100: { calories: 380, protein: 13, carbs: 64, fat: 7, fiber: null, extendedNutrition: { calciumMg: 34.21 } }, portions: [{ id: 'cup', name: 'taza', portionQuantity: 1, canonicalQuantity: 80 }] } };
const source = () => createFoodEntry({ date, time: '08:15', quantity: '1.5', templateId: template.id, templateRevision: 10, portionId: 'cup' }, [template], uuid(1), 1000);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const host = name => props => React.createElement(name, props, props.children);

async function harness(screen, { commit = async () => {}, params = {}, documents = [source()] } = {}) {
  let view, user = { id: 1 }, guard, guardHandler;
  const focusEntries = new Map(), alerts = [];
  let meals = { mealDocuments: documents }, templates = [template];
  const writes = [], selections = [], backs = [], removals = [];
  const actions = { registerMealLogs: async docs => { writes.push(docs); await commit(docs); } };
  meals = { ...meals, ...actions, deleteFood: (...args) => removals.push(args) };
  const navigation = { dispatch: action => backs.push(action) };
  const router = { back: () => backs.push('back') };
  const stubs = {
    react: React, 'react/jsx-runtime': local('react/jsx-runtime'),
    'expo-router': { useRouter: () => router, useNavigation: () => navigation, useLocalSearchParams: () => ({ dateId: date, ids: uuid(1), foodId: uuid(1), time: '08:15', ...params }),
      useFocusEffect(cb) { React.useEffect(() => { const entry = { cb, cleanup: cb() }; focusEntries.set(cb, entry); return () => { entry.cleanup?.(); focusEntries.delete(cb); }; }, [cb]); } },
    'expo-router/react-navigation': { usePreventRemove(value, handler) { guard = value; guardHandler = handler; } },
    'expo-crypto': { randomUUID: crypto.randomUUID },
    'react-native': { View: host('View'), ScrollView: host('ScrollView'), KeyboardAvoidingView: host('KeyboardAvoidingView'), TouchableOpacity: host('Touch'), TextInput: host('TextInput'),
      Platform: { OS: 'android' }, Alert: { alert: (...args) => alerts.push(args) },
      FlatList: props => React.createElement('FlatList', props, props.data.map((item, index) => React.createElement(React.Fragment, { key: item.id }, props.renderItem({ item, index })))) },
    '@/components/ui': Object.fromEntries(['Button', 'Card', 'Field', 'Icon', 'Input', 'Screen', 'Sheet', 'Text'].map(name => [name, host(name)])),
    '@/theme': { font: {}, makeStyles: () => () => new Proxy({}, { get: () => ({}) }), useTheme: () => ({ colors: {} }) },
    '@/lib/food-recents': local('./src/lib/food-recents.ts'), '@/lib/nutrition': local('./src/lib/nutrition.ts'),
    '@/hooks/use-auth': { useAuth: () => ({ user, isGuest: false }) },
    '@/hooks/use-meal-store': { useMealActions: () => actions, useMealStore: () => meals },
    './use-meal-store': { useMealActions: () => actions },
    '@/hooks/use-food-library-store': { useFoodLibraryStore: () => ({ templateDocuments: templates, isLibraryReady: true }) },
    '@/hooks/use-logs-date': { logsDateStore: { set: value => selections.push(value) } },
    '@/lib/dates': { ...dates, todayId: () => date, currentTimeString: () => '08:15' },
    './calendar-month': { CalendarMonth: host('CalendarMonth') },
  };
  const cache = new Map();
  stubs['@/components/ui'].Sheet = props => React.createElement('Sheet', props, props.children, props.footer);
  stubs['@/components/ui'].DateTimePickerField = props => React.createElement('Input', { ...props, editable: !props.disabled, onChangeText: props.onChange });
  function load(relative) {
    const filename = path.join(root, relative);
    if (cache.has(filename)) return cache.get(filename).exports;
    const m = new Module(filename, module); m.filename = filename; cache.set(filename, m);
    m.require = name => {
      if (name in stubs) return stubs[name];
      if (name === '@/hooks/use-meal-receipt') return load('src/hooks/use-meal-receipt.ts');
      if (name === './choice-row') return load('src/components/meal/choice-row.tsx');
      if (name.startsWith('./')) return local(path.join(path.dirname(filename), name));
      return local(name);
    };
    m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    return m.exports;
  }
  const Component = load(`src/components/meal/${screen}.tsx`).default;
  const tree = () => React.createElement(Component);
  await renderer.act(async () => { view = renderer.create(tree()); });
  const button = title => view.root.findAllByType('Button').find(node => node.props.title === title);
  const field = label => view.root.findAllByType('Input').find(node => node.props.accessibilityLabel === label);
  const click = async title => { assert.ok(button(title), `missing ${title}`); await renderer.act(async () => { await button(title).props.onPress(); }); };
  const labelled = (label, prop) => view.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props[prop] === 'function')[0];
  const press = async label => { assert.ok(labelled(label, 'onPress'), `missing ${label}`); await renderer.act(async () => { await labelled(label, 'onPress').props.onPress(); }); };
  return { writes, backs, selections, removals, alerts, button, field, press, labelled,
    sheet: () => view.root.findByType('Sheet'),
    rowActions: () => view.root.findAllByType('Touch').map(n => n.props.accessibilityLabel).filter(label => /^(Agregar|Quitar) /.test(label ?? '')),
    text: () => view.root.findAllByType('Text').map(n => [n.props.children].flat().join('')),
    async type(label, value) { assert.ok(labelled(label, 'onChangeText'), `missing input ${label}`); await renderer.act(async () => { labelled(label, 'onChangeText').props.onChangeText(value); }); },
    get guard() { return guard; },
    async fill(label, value) { assert.ok(field(label), `missing field ${label}`); await renderer.act(async () => { field(label).props.onChangeText(value); }); },
    click,
    async begin(title) { let pending; await renderer.act(async () => { pending = button(title).props.onPress(); await tick(); }); return pending ? { pending } : {}; },
    async settle(gate, pending) { await renderer.act(async () => { gate.resolve(); await pending; await tick(); }); },
    async reject(gate, pending) { await renderer.act(async () => { gate.reject(Error('disk unavailable')); await pending; }); },
    async blur() { await renderer.act(async () => { for (const entry of focusEntries.values()) entry.cleanup?.(); }); },
    async refocus() { await renderer.act(async () => { for (const entry of focusEntries.values()) entry.cleanup = entry.cb(); }); },
    async account(id) { user = { id }; await renderer.act(async () => { view.update(tree()); }); },
    async changeDocuments(next) { meals = { ...meals, mealDocuments: next }; await renderer.act(async () => { view.update(tree()); }); },
    async changeTemplates(next) { templates = next; await renderer.act(async () => { view.update(tree()); }); },
    async close() { await renderer.act(async () => view.unmount()); },
  };
}

test('RN library registration preserves portions and waits for a durable receipt; double presses write once', async () => {
  const gate = deferred(), h = await harness('react-native-food-entry-screen', { commit: () => gate.promise });
  try {
    await h.press('Agregar Avena'); await h.type('Cantidad de Avena', '1,5');
    const { pending } = await h.begin('Guardar');
    assert.equal(h.guard, true); assert.equal(h.writes.length, 1); assert.equal(h.backs.length, 0);
    assert.equal(h.writes[0][0].canonicalQuantity, 120); assert.equal(h.writes[0][0].entry.portionSnapshot.name, 'taza');
    assert.equal(h.writes[0][0].nutritionSnapshot.nutritionPer100.fiber, null);
    await h.click('Guardar'); assert.equal(h.writes.length, 1);
    await h.settle(gate, pending); assert.deepEqual(h.selections, [date]); assert.equal(h.backs.length, 1); assert.equal(h.guard, false);
  } finally { await h.close(); }
});

test('RN multi-add records every selected food once, with stable ids across a failed receipt', async () => {
  let fail = true;
  const pan = { ...template, id: uuid(3), name: 'Pan', updatedAt: 5, details: { ...template.details, portions: [] } };
  const h = await harness('react-native-food-entry-screen', { commit: async () => { if (fail) throw Error('disk'); } });
  try {
    await h.changeTemplates([template, pan]);
    await h.press('Agregar Avena'); await h.press('Mis alimentos'); assert.ok(h.labelled('Quitar Avena', 'onPress'), 'selected food is a matching personal template'); await h.press('Agregar Pan'); await h.press('Más Pan');
    assert.equal(h.labelled('Cantidad de Pan', 'onChangeText').props.value, '110');
    await h.click('Guardar'); assert.equal(h.backs.length, 0);
    const first = h.writes[0];
    assert.equal(first.length, 2); assert.notEqual(first[0].id, first[1].id);
    assert.deepEqual(first.map(d => d.templateId), [uuid(2), uuid(3)]);
    assert.equal(first[1].canonicalQuantity, 110);
    fail = false; await h.click('Guardar');
    assert.deepEqual(h.writes[1].map(d => d.id), first.map(d => d.id)); assert.equal(h.backs.length, 1);
  } finally { await h.close(); }
});

test('RN switching a selected food to grams resets its quantity and records grams', async () => {
  const h = await harness('react-native-food-entry-screen');
  try {
    await h.press('Agregar Avena'); await h.press('gramos');
    assert.equal(h.labelled('Cantidad de Avena', 'onChangeText').props.value, '100');
    await h.click('Guardar');
    assert.equal(h.writes[0][0].canonicalQuantity, 100); assert.equal(h.writes[0][0].entry.portionSnapshot, undefined);
  } finally { await h.close(); }
});

test('RN registration retries the exact document after a failed local receipt', async () => {
  let fail = true;
  const h = await harness('react-native-food-entry-screen', { commit: async () => { if (fail) throw Error('disk'); } });
  try {
    await h.press('Agregar Avena'); await h.click('Guardar'); assert.equal(h.backs.length, 0);
    fail = false; await h.click('Guardar');
    assert.equal(h.writes.length, 2); assert.strictEqual(h.writes[0], h.writes[1]); assert.equal(h.backs.length, 1);
  } finally { await h.close(); }
});

test('RN late receipt cannot navigate while blurred and finishes only when that draft is focused', async () => {
  const gate = deferred(), h = await harness('react-native-food-entry-screen', { commit: () => gate.promise });
  try {
    await h.press('Agregar Avena'); const { pending } = await h.begin('Guardar');
    await h.blur(); await h.settle(gate, pending); assert.equal(h.backs.length, 0); assert.deepEqual(h.selections, []);
    await h.refocus(); assert.equal(h.backs.length, 1); assert.deepEqual(h.selections, [date]);
  } finally { await h.close(); }
});

test('RN account replacement discards a draft and ignores its late save receipt', async () => {
  const gate = deferred(), h = await harness('react-native-food-entry-screen', { commit: () => gate.promise });
  try {
    await h.press('Agregar Avena'); const { pending } = await h.begin('Guardar');
    await h.account(2); await h.settle(gate, pending);
    assert.equal(h.backs.length, 0); assert.deepEqual(h.selections, []); assert.ok(h.labelled('Agregar Avena', 'onPress'));
  } finally { await h.close(); }
});

test('RN stale library revision is rejected before writing', async () => {
  const h = await harness('react-native-food-entry-screen');
  try { await h.press('Agregar Avena'); await h.changeTemplates([{ ...template, updatedAt: 11 }]); await h.click('Guardar'); assert.equal(h.writes.length, 0); }
  finally { await h.close(); }
});

test('RN custom form keeps unknowns, explicit zero, portion normalization and extended nutrients', async () => {
  const h = await harness('react-native-food-entry-screen');
  try {
    await h.click('Crear alimento nuevo'); await h.fill('Nombre del alimento', 'Café'); await h.click('Mililitros (ml)'); await h.fill('Cantidad consumida', '200');
    await h.click('Etiqueta por porción'); await h.fill('Tamaño de la porción de la etiqueta', '50');
    for (const [label, value] of [['Energía', '10'], ['Proteínas', '0'], ['Carbohidratos', '2'], ['Grasas', '0'], ['Sodio', '0']]) await h.fill(label, value);
    await h.click('Otros nutrientes'); await h.fill('Cafeína', '20'); await h.click('Registrar alimento');
    const doc = h.writes[0][0], n = doc.nutritionSnapshot.nutritionPer100;
    assert.equal(doc.canonicalQuantity, 200); assert.equal(doc.nutritionSnapshot.canonicalUnit, 'ml');
    assert.equal(n.calories, 20); assert.equal(n.fat, 0); assert.equal(n.sodiumMg, 0); assert.equal(n.fiber, undefined); assert.equal(n.extendedNutrition.caffeineMg, 40);
  } finally { await h.close(); }
});

test('RN copy preserves historical snapshots, IDs on retry, original date and rejects stale source revisions', async () => {
  let fail = true;
  const h = await harness('react-native-copy-screen', { commit: async () => { if (fail) throw Error('disk'); } });
  try {
    await h.fill('Fecha de destino', '2026-11-01'); await h.click('Elegir una hora'); await h.fill('Hora de destino', '14:25'); await h.click('Copiar registros');
    const doc = h.writes[0][0]; assert.notEqual(doc.id, uuid(1)); assert.deepEqual(doc.nutritionSnapshot, source().nutritionSnapshot);
    assert.deepEqual(doc.copySource, { id: uuid(1), updatedAt: 1000 }); assert.equal(h.backs.length, 0);
    fail = false; await h.click('Copiar registros'); assert.strictEqual(h.writes[0], h.writes[1]); assert.equal(h.backs.length, 1); assert.deepEqual(h.selections, ['2026-11-01']);
  } finally { await h.close(); }
  const stale = await harness('react-native-copy-screen');
  try { await stale.changeDocuments([{ ...source(), updatedAt: 1001 }]); await stale.click('Copiar registros'); assert.equal(stale.writes.length, 0); }
  finally { await stale.close(); }
});

test('RN editing uses historical portion conversions and cannot overwrite a changed source', async () => {
  const h = await harness('react-native-food-edit-screen');
  try {
    await h.fill('Cantidad del registro', '2'); await h.fill('Hora del registro', '19:15'); await h.click('Guardar cambios');
    const doc = h.writes[0][0]; assert.equal(doc.id, uuid(1)); assert.equal(doc.canonicalQuantity, 160); assert.deepEqual(doc.nutritionSnapshot, source().nutritionSnapshot);
    assert.equal(dates.chileDateParts(doc.consumedAt).hour, 19);
  } finally { await h.close(); }
  const stale = await harness('react-native-food-edit-screen');
  try { await stale.changeDocuments([{ ...source(), updatedAt: 1001 }]); await stale.click('Guardar cambios'); assert.equal(stale.writes.length, 0); }
  finally { await stale.close(); }
});

test('RN editing shows food brand when present and preserves nutritionSnapshot.brand on save', async () => {
  const base = source();
  const branded = { ...base, nutritionSnapshot: { ...base.nutritionSnapshot, brand: '  Quaker  ' } };
  const h = await harness('react-native-food-edit-screen', { documents: [branded] });
  try {
    assert.equal(h.sheet().props.subtitle, 'Avena · Quaker');
    await h.fill('Cantidad del registro', '2'); await h.fill('Hora del registro', '19:15'); await h.click('Guardar cambios');
    const doc = h.writes[0][0];
    assert.deepEqual(doc.nutritionSnapshot, branded.nutritionSnapshot);
    assert.equal(doc.nutritionSnapshot.brand, '  Quaker  ');
  } finally { await h.close(); }
  const blank = { ...base, nutritionSnapshot: { ...base.nutritionSnapshot, brand: '   ' } };
  const withoutBrand = await harness('react-native-food-edit-screen', { documents: [blank] });
  try { assert.equal(withoutBrand.sheet().props.subtitle, 'Avena'); }
  finally { await withoutBrand.close(); }
});

test('queued RN callbacks check current documents and delete confirmation cannot survive blur', async () => {
  const h = await harness('react-native-copy-screen');
  try {
    const queued = h.button('Copiar registros').props.onPress;
    await h.changeDocuments([{ ...source(), updatedAt: 1001 }]);
    await renderer.act(async () => { await queued(); });
    assert.equal(h.writes.length, 0);
  } finally { await h.close(); }
  const edit = await harness('react-native-food-edit-screen');
  try {
    await edit.click('Eliminar registro');
    const confirm = edit.alerts[0][2].find(button => button.text === 'Eliminar').onPress;
    await edit.blur(); await renderer.act(async () => { confirm(); });
    assert.equal(edit.removals.length, 0); assert.equal(edit.backs.length, 0);
    await edit.refocus(); await renderer.act(async () => { confirm(); });
    assert.equal(edit.removals.length, 0, 'returning to the same screen cannot revive the old delete confirmation');
  } finally { await edit.close(); }
});

test('RN move rejects nonexistent Chilean DST times and changed/deleted selections', async () => {
  const dst = await harness('react-native-move-screen', { params: { dateId: '2026-09-06' }, documents: [{ ...source(), consumedAt: dates.epochForChileDateTime('2026-09-06', '08:15') }] });
  try { await dst.fill('Nueva hora', '00:30'); await dst.click('Mover a las 00:30'); assert.equal(dst.writes.length, 0); }
  finally { await dst.close(); }
  const h = await harness('react-native-move-screen');
  try { await h.changeDocuments([{ ...source(), _deleted: true, updatedAt: 1001 }]); await h.click('Mover a las 13:00'); assert.equal(h.writes.length, 0); }
  finally { await h.close(); }
  const valid = await harness('react-native-move-screen');
  try { await valid.click('Mover a las 13:00'); assert.equal(valid.writes.length, 1); assert.equal(dates.chileDateParts(valid.writes[0][0].consumedAt).hour, 13); }
  finally { await valid.close(); }
});

test('RN selection expands in matching order and hidden drafts retain quantity, portion and durable batch', async () => {
  const pan={...template,id:uuid(3),name:'Pan',details:{...template.details,portions:[]}};
  const yogur={...template,id:uuid(4),name:'Yogur',isOfficial:true};
  const h=await harness('react-native-food-entry-screen',{documents:[]});
  try {
    await h.changeTemplates([yogur,pan,template]);
    assert.deepEqual(h.rowActions(),['Agregar Avena','Agregar Pan','Agregar Yogur']);
    assert.ok(h.text().includes('1 taza · 304 kcal · 10,4 P · 51,2 C · 5,6 G'));
    assert.ok(h.text().includes('100 g · 380 kcal · 13 P · 64 C · 7 G'));
    await h.press('Agregar Pan'); await h.press('Más Pan');
    assert.deepEqual(h.rowActions(),['Agregar Avena','Quitar Pan','Agregar Yogur']);
    assert.ok(h.text().includes('110 g · 418 kcal · 14,3 P · 70,4 C · 7,7 G'));
    await h.press('Agregar Yogur'); await h.type('Cantidad de Yogur','1,5');
    assert.ok(h.text().includes('1,5 taza · 456 kcal · 15,6 P · 76,8 C · 8,4 G'));
    await h.type('Buscar alimento','Avena');
    assert.deepEqual(h.rowActions(),['Agregar Avena']);
    assert.ok(h.text().includes('2 alimentos')); assert.ok(h.text().includes('874 kcal a las 08:15'));
    await h.press('Mis alimentos');
    assert.deepEqual(h.rowActions(),['Agregar Avena','Quitar Pan']);
    assert.equal(h.labelled('Cantidad de Pan','onChangeText').props.value,'110');
    await h.press('Recientes');
    assert.deepEqual(h.rowActions(),['Agregar Avena','Quitar Pan','Quitar Yogur']);
    assert.equal(h.labelled('Cantidad de Yogur','onChangeText').props.value,'1,5');
    await h.press('Quitar Pan');
    assert.deepEqual(h.rowActions(),['Agregar Avena','Agregar Pan','Quitar Yogur']);
    await h.press('Agregar Pan'); await h.type('Cantidad de Pan','110');
    await h.type('Buscar alimento','no-existe'); assert.deepEqual(h.rowActions(),[]);
    await h.click('Guardar');
    assert.equal(h.writes.length,1); assert.equal(h.writes[0].length,2);
    const selected=new Map(h.writes[0].map(doc=>[doc.templateId,doc]));
    assert.equal(selected.get(uuid(3)).canonicalQuantity,110);
    assert.equal(selected.get(uuid(4)).canonicalQuantity,120);
    assert.equal(selected.get(uuid(4)).entry.portionSnapshot.name,'taza');
    assert.equal(h.backs.length,1);
  } finally { await h.close(); }
});

test('RN Sugeridos ranks by the target hour and prefills the last logged portion and quantity', async () => {
  // The screen ranks against the real clock, so history is relative to today's Chilean date.
  const pan={...template,id:uuid(3),name:'Pan',details:{...template.details,portions:[]}};
  const yogur={...template,id:uuid(4),name:'Yogur',isOfficial:true};
  const day=offset=>dates.shiftDateId(dates.todayId(),-offset);
  const logged=(food,offset,time,quantity,portionId,n)=>createFoodEntry({date:day(offset),time,quantity,templateId:food.id,templateRevision:food.updatedAt,portionId},[template,pan],uuid(n),1000);
  const documents=[logged(template,1,'08:00','2','cup',11),logged(pan,2,'09:00','250','',12),logged(pan,3,'22:00','200','',13)];
  const h=await harness('react-native-food-entry-screen',{documents});
  try {
    await h.changeTemplates([yogur,pan,template]);
    const tabs=h.sheet().findAllByType('Touch').filter(n=>n.props.accessibilityRole==='tab');
    assert.deepEqual(tabs.map(n=>n.props.accessibilityLabel),['Sugeridos','Recientes','Frecuentes','Mis alimentos']);
    assert.equal(tabs[0].props.accessibilityState.selected,true);
    assert.deepEqual(h.rowActions(),['Agregar Avena','Agregar Pan']);
    assert.ok(h.text().includes('2 taza · 608 kcal · 20,8 P · 102,4 C · 11,2 G'));
    assert.ok(h.text().includes('250 g · 950 kcal · 32,5 P · 160 C · 17,5 G'));
    // The Sheet stub does not render its action, so open the date/time panel through that prop.
    assert.equal(h.sheet().props.action.props.accessibilityLabel,'Cambiar fecha y hora, ahora 08:15');
    await renderer.act(async()=>{ h.sheet().props.action.props.onPress(); });
    await h.fill('Hora del alimento','22:30');
    assert.deepEqual(h.rowActions(),['Agregar Pan','Agregar Avena']);
    await h.press('Agregar Avena');
    assert.equal(h.labelled('Cantidad de Avena','onChangeText').props.value,'2');
    assert.equal(h.labelled('taza','onPress').props.accessibilityState.selected,true);
    await h.press('Agregar Pan');
    assert.equal(h.labelled('Cantidad de Pan','onChangeText').props.value,'250');
    await h.type('Buscar alimento','Yogur'); await h.press('Agregar Yogur');
    assert.equal(h.labelled('Cantidad de Yogur','onChangeText').props.value,'1');
    await h.click('Guardar');
    assert.equal(h.writes.length,1);
    const saved=new Map(h.writes[0].map(doc=>[doc.templateId,doc]));
    assert.equal(saved.get(template.id).canonicalQuantity,160); assert.equal(saved.get(template.id).entry.portionSnapshot.portionId,'cup');
    assert.equal(saved.get(pan.id).canonicalQuantity,250); assert.equal(saved.get(pan.id).entry.portionSnapshot,undefined);
    assert.equal(saved.get(yogur.id).canonicalQuantity,80);
    assert.equal(h.backs.length,1);
  } finally { await h.close(); }
});

// Instrument only the test-loaded module to reach its real private renderer.
// No helper is exported by production code and no geometry is duplicated here.
async function weightLineHarness(points) {
  const filename=path.join(root,'src/components/meal/react-native-summary.tsx');
  const m=new Module(filename,module); m.filename=filename;
  const stubs={react:React,'react/jsx-runtime':local('react/jsx-runtime'),
    'react-native':{View:host('View'),ScrollView:host('ScrollView'),TouchableOpacity:host('Touch')},
    '@/components/ui':{},'@/hooks/use-meal-store':{},'@/hooks/use-weight-store':{},'@/hooks/use-preferences-store':{},
    '@/lib/day-targets':local('./src/lib/day-targets.ts'),'@/lib/dates':dates,
    '@/lib/nutrition':local('./src/lib/nutrition.ts'),'@/lib/summary-buckets':local('./src/lib/summary-buckets.ts'),
    '@/theme':{font:{},makeStyles:()=>()=>({}),useTheme:()=>({colors:{macroProtein:'#2F5BEA'}})},'./native/interface-contract':{}};
  m.require=name=>{if(name in stubs)return stubs[name];throw Error('Unexpected '+name);};
  const code=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  m._compile(code+'\nexports.__WeightLine=WeightLine;',filename);
  let tree;
  await renderer.act(async()=>{tree=renderer.create(React.createElement(m.exports.__WeightLine,{points}));});
  await renderer.act(async()=>tree.root.findAllByType('View').find(n=>n.props.onLayout).props.onLayout({nativeEvent:{layout:{width:312}}}));
  return {tree, async close(){await renderer.act(async()=>tree.unmount());}};
}
function lineSegments(tree){
  return tree.root.findAllByType('View').filter(n=>n.props.style?.height===3).map(n=>{
    const s=n.props.style,a=parseFloat(s.transform[0].rotate),dx=Math.cos(a)*s.width,dy=Math.sin(a)*s.width;
    return {x1:s.left+s.width/2-dx/2,x2:s.left+s.width/2+dx/2,y1:s.top+1.5-dy/2,y2:s.top+1.5+dy/2,color:s.backgroundColor};
  });
}
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-6,`${actual} != ${expected}`);
test('summary weight renderer spaces irregular observations by calendar days and preserves equal-weight geometry',async()=>{
  const h=await weightLineHarness(['2026-11-01','2026-11-02','2026-11-10'].map(date=>({date,kg:70})));
  try{
    const [a,b]=lineSegments(h.tree);near(a.x1,4);near(a.x2,4+304/9);near(b.x1,a.x2);near(b.x2,308);
    for(const s of [a,b]){near(s.y1,8);near(s.y2,8);assert.equal(s.color,'#2F5BEA');}
    const dot=h.tree.root.findAllByType('View').find(n=>n.props.style?.width===10);near(dot.props.style.left,303);near(dot.props.style.top,3);
  }finally{await h.close();}
});
test('summary weight renderer uses UTC calendar spacing through DST, leap day and year boundaries',async()=>{
  for(const [dateset,fraction] of [
    [['2026-09-05','2026-09-06','2026-09-08'],1/3],
    [['2028-02-28','2028-02-29','2028-03-02'],1/3],
    [['2026-12-30','2027-01-01','2027-01-05'],1/3],
  ]){
    const h=await weightLineHarness(dateset.map((date,i)=>({date,kg:70-i})));
    try{const[a,b]=lineSegments(h.tree);near(a.x1,4);near(a.x2,4+304*fraction);near(b.x1,a.x2);near(b.x2,308);near(a.y1,8);near(a.y2,35);near(b.y2,62);}finally{await h.close();}
  }
});
test('summary weight renderer keeps one observation at the right edge without a line',async()=>{
  const h=await weightLineHarness([{date:'2026-11-10',kg:70}]);
  try{assert.equal(lineSegments(h.tree).length,0);const dot=h.tree.root.findAllByType('View').find(n=>n.props.style?.width===10);near(dot.props.style.left,303);near(dot.props.style.top,3);}finally{await h.close();}
});

// --- BAL-105 copy/clipboard ---
test('RN copy defaults to the original hours and shows the destination day after the durable receipt', async () => {
  const h = await harness('react-native-copy-screen');
  try {
    assert.equal(h.field('Hora de destino'), undefined, 'the single-time field is hidden by default');
    assert.match(h.sheet().props.subtitle, /horas originales/);
    await h.fill('Fecha de destino', '2026-11-01'); await h.click('Copiar registros');
    const doc = h.writes[0][0];
    assert.equal(dates.chileTimeString(doc.consumedAt), '08:15'); assert.equal(dates.toDateId(new Date(doc.consumedAt)), '2026-11-01');
    assert.deepEqual(h.selections, ['2026-11-01']); assert.equal(h.backs.length, 1);
  } finally { await h.close(); }
});

test('RN copy rejects an original hour inside the Chilean DST gap and accepts an explicit override', async () => {
  const h = await harness('react-native-copy-screen', { documents: [{ ...source(), consumedAt: dates.epochForChileDateTime(date, '00:30') }] });
  try {
    await h.fill('Fecha de destino', '2026-09-06'); await h.click('Copiar registros');
    assert.equal(h.writes.length, 0); assert.ok(h.text().some(line => /Las 00:30 no existen/.test(line)));
    await h.click('Elegir una hora'); await h.fill('Hora de destino', '09:00'); await h.click('Copiar registros');
    assert.equal(h.writes.length, 1); assert.equal(dates.chileTimeString(h.writes[0][0].consumedAt), '09:00');
    assert.deepEqual(h.selections, ['2026-09-06']);
  } finally { await h.close(); }
});

test('RN copy does not treat an empty chosen time as the original hours', async () => {
  const h = await harness('react-native-copy-screen');
  try {
    await h.fill('Fecha de destino', '2026-11-01'); await h.click('Elegir una hora'); await h.fill('Hora de destino', '');
    assert.equal(h.button('Copiar registros').props.disabled, true);
    await h.click('Copiar registros');
    assert.equal(h.writes.length, 0); assert.ok(h.text().includes('Elige una hora de destino.'));
    await h.fill('Hora de destino', '10:00'); await h.click('Copiar registros');
    assert.equal(h.writes.length, 1); assert.equal(dates.chileTimeString(h.writes[0][0].consumedAt), '10:00');
  } finally { await h.close(); }
});

async function clipboardDiary({ start = '2026-10-16', today = date, commit = async () => {} } = {}) {
  const navigation = local('./src/lib/log-navigation.ts');
  const nav = navigation.createLogNavigation(start);
  const at = (day, time, n) => ({ ...source(), id: uuid(n), consumedAt: dates.epochForChileDateTime(day, time), updatedAt: 1000 + n });
  let documents = [at(start, '08:15', 11), at(start, '19:40', 12)];
  const listeners = new Set(), writes = [], pushes = [], alerts = [];
  const publish = next => { documents = next; listeners.forEach(listener => listener()); };
  const useDocuments = () => React.useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => documents);
  const actions = { deleteMultipleFoods() {}, registerMealLogs: async docs => { writes.push(docs); await commit(docs); const byId = new Map(documents.map(d => [d.id, d])); docs.forEach(d => byId.set(d.id, d)); publish([...byId.values()]); } };
  const host = name => props => React.createElement(name, props, props.children);
  const stubs = {
    react: React, 'react/jsx-runtime': local('react/jsx-runtime'),
    'react-native': { View: host('View'), ScrollView: host('ScrollView'), TouchableOpacity: host('TouchableOpacity'), Alert: { alert: (...args) => alerts.push(args) } },
    'expo-router': { useRouter: () => ({ push: value => pushes.push(value) }), useFocusEffect: fn => React.useEffect(fn, [fn]) },
    'expo-router/react-navigation': { useIsFocused: () => true },
    'expo-crypto': { randomUUID: crypto.randomUUID },
    'react-native-reanimated': { __esModule: true, default: { View: host('AnimatedView') }, useSharedValue: v => React.useRef({ value: v }).current,
      useAnimatedStyle: () => ({}), useAnimatedReaction() {}, useDerivedValue: read => ({ get value() { return read(); } }), withTiming: v => v, runOnJS: fn => fn },
    '@/components/ui': { Button: host('Button'), Card: host('Card'), Icon: host('Icon'), Text: host('Text') },
    '@/theme': { font: { regular: 'Inter', semibold: 'InterSemiBold', displaySmall: 'BricolageSemiBold16', titleSheet: 'BricolageBold22' },
      makeStyles: () => () => new Proxy({}, { get: () => ({}) }), useTheme: () => ({ colors: { macroFat: '#C2336B' } }) },
    '@/lib/nutrition': { formatCalories: n => String(Math.round(n)) },
    '@/hooks/use-meal-store': {
      useMealDay: day => { const docs = useDocuments(); return React.useMemo(() => ({ foods: docs.filter(d => dates.toDateId(new Date(d.consumedAt)) === day).map(d => ({ id: d.id, name: 'Avena', calories: 310, time: dates.chileTimeString(d.consumedAt), consumedAt: d.consumedAt })) }), [docs, day]); },
      useMealHydrated: () => true, useMealActions: () => actions, useMealStore: () => ({ mealDocuments: useDocuments() }),
    },
    '@/hooks/use-preferences-store': { usePreferencesStore: () => ({}) },
    '@/hooks/use-logs-date': { logsDateStore: nav,
      useLogsSelectedDate: () => [React.useSyncExternalStore(nav.subscribe, nav.get), nav.set],
      useLogsDateRevision: () => React.useSyncExternalStore(nav.subscribe, nav.getRevision) },
    '@/lib/dates': dates,
    '@/lib/diary-clipboard': local('./src/lib/diary-clipboard.ts'),
    './date-strip-header': { DateStripHeader: host('DateHeader') }, './sticky-macro-header': { COMPACT_SUMMARY_HEIGHT: 40, StickyMacroHeader: host('Summary') },
    './native-day-window': { NativeDayWindow: props => React.createElement('Pager', props, props.renderDay(props.dateId)) },
    './meal-group-feed': { SUMMARY_HEIGHT: 208, MealGroupFeed: host('Feed') },
    './hour-sheet': { HourSheet: host('HourSheet') },
    './native/copy-selection-contract': local('./src/components/meal/native/copy-selection-contract.ts'),
  };
  const load = relative => {
    const filename = path.join(root, relative), m = new Module(filename, module); m.filename = filename;
    m.require = name => { if (name in stubs) return stubs[name]; throw Error('Unexpected ' + name); };
    m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    return m.exports;
  };
  const { ReactNativeDiary } = load('src/components/meal/react-native-diary.tsx');
  let view;
  await renderer.act(async () => { view = renderer.create(React.createElement(ReactNativeDiary, { today })); });
  const control = label => view.root.findAllByType('TouchableOpacity').find(node => node.props.accessibilityLabel === label);
  const feed = () => view.root.findByType('Feed').props;
  const hourSheet = () => view.root.findAllByType('HourSheet')[0]?.props;
  return { nav, writes, pushes, alerts, control, feed, hourSheet, at,
    get documents() { return documents; },
    pager: () => view.root.findByType('Pager').props,
    async select(ids) { await renderer.act(async () => { feed().onLongPressGroup(ids); }); },
    async click(label) { assert.ok(control(label), `missing ${label}`); await renderer.act(async () => { await control(label).props.onPress(); }); },
    async go(day) { await renderer.act(async () => { nav.set(day); }); },
    async change(next) { await renderer.act(async () => { publish(next); }); },
    async close() { await renderer.act(async () => view.unmount()); },
  };
}

test('diary carry-on-navigate carries selection into copy tray, restores on return, and pastes at original hours', async () => {
  const h = await clipboardDiary();
  try {
    await h.select([uuid(11), uuid(12)]);
    assert.equal(h.pager().scrollEnabled, true, 'horizontal swipe stays enabled to carry selection across days');
    assert.ok(h.control('Copiar') && h.control('Mover') && h.control('Eliminar'));
    // Navigate directly to another day without pressing Copiar first
    await h.go('2026-10-20');
    assert.equal(h.pager().scrollEnabled, true);
    assert.ok(h.control('Pegar en sus horas'));
    // Return to source day before dropping restores selection checkboxes
    await h.go('2026-10-16');
    assert.equal(h.pager().scrollEnabled, true);
    assert.ok(h.control('Copiar'));
    // Navigate again and paste at original hours
    await h.go('2026-10-20');
    await h.click('Pegar en sus horas');
    assert.equal(h.writes.length, 1);
    assert.deepEqual(h.writes[0].map(d => dates.chileTimeString(d.consumedAt)), ['08:15', '19:40']);
    assert.ok(h.writes[0].every(d => dates.toDateId(new Date(d.consumedAt)) === '2026-10-20'));
    assert.equal(h.control('Vaciar portapapeles'), undefined, 'successful paste consumes the clipboard');
  } finally { await h.close(); }
});

test('diary copy keeps frozen IDs after a failed receipt and guards double presses', async () => {
  let fail = true;
  const gate = deferred();
  let gated = false;
  const h = await clipboardDiary({
    commit: async () => {
      if (fail) throw Error('disk');
      if (gated) await gate.promise;
    },
  });
  try {
    await h.select([uuid(11)]);
    await h.go('2026-10-20');
    assert.ok(h.control('Pegar 08:15'));
    await h.click('Pegar 08:15');
    assert.equal(h.alerts.length, 1);
    assert.ok(h.control('Pegar 08:15'));
    fail = false;
    gated = true;
    let first;
    await renderer.act(async () => { first = h.control('Pegar 08:15').props.onPress(); await h.control('Pegar 08:15').props.onPress(); await tick(); });
    await renderer.act(async () => { gate.resolve(); await first; await tick(); });
    assert.equal(h.writes.length, 2, 'second press while saving does not write again');
    assert.deepEqual(h.writes[1].map(d => d.id), h.writes[0].map(d => d.id), 'retry preserves frozen IDs');
    assert.equal(h.control('Vaciar portapapeles'), undefined);
  } finally { await h.close(); }
});

test('diary Mover keeps items in transit without deleting until dropped across days or via HourSheet', async () => {
  const h = await clipboardDiary();
  try {
    await h.select([uuid(11)]);
    await h.click('Mover');
    assert.equal(h.writes.length, 0, 'entering Mover does not delete source items');
    assert.equal(h.feed().trayMode, 'move');
    assert.ok(h.feed().movingFoodIds.has(uuid(11)));
    assert.ok(h.control('Hora exacta'));
    // Open vernier HourSheet on same day and move to 14:30
    await h.click('Hora exacta');
    assert.ok(h.hourSheet() && h.hourSheet().visible === true);
    await renderer.act(async () => { await h.hourSheet().onConfirm('14:30'); });
    assert.equal(h.writes.length, 1);
    assert.equal(h.writes[0][0].id, uuid(11));
    assert.equal(dates.chileTimeString(h.writes[0][0].consumedAt), '14:30');
    assert.equal(h.control('Hora exacta'), undefined, 'one-shot move clears tray after drop');

    // Cross-day move via carry-on-navigate + switching tray to Mover
    await h.select([uuid(12)]);
    await h.go('2026-10-22');
    await h.click('Modo mover');
    assert.ok(h.control('Mover 19:40'));
    await h.click('Mover 19:40');
    assert.equal(h.writes.length, 2);
    assert.equal(h.writes[1][0].id, uuid(12));
    assert.equal(dates.toDateId(new Date(h.writes[1][0].consumedAt)), '2026-10-22');
    assert.equal(h.control('Mover 19:40'), undefined);
  } finally { await h.close(); }
});

test('diary rejects stale revision copy and drops via empty/populated quick-hour callback', async () => {
  const h = await clipboardDiary();
  try {
    await h.select([uuid(11)]);
    await h.click('Copiar');
    assert.ok(h.feed().copiedFoodIds.has(uuid(11)), 'source day marks copied food IDs');
    // Drop via quick-hour / inline callback on same day
    await renderer.act(async () => { await h.feed().onDropAtHour('15:00'); });
    assert.equal(h.writes.length, 1);
    assert.equal(dates.chileTimeString(h.writes[0][0].consumedAt), '15:00');
    assert.equal(h.control('Vaciar portapapeles'), undefined);

    // Stale revision rejected cleanly
    await h.select([uuid(11)]);
    await h.click('Copiar');
    await h.change(h.documents.map(d => d.id === uuid(11) ? { ...d, updatedAt: 2000 } : d));
    await h.go('2026-10-23');
    await h.click('Pegar 08:15');
    assert.equal(h.writes.length, 1);
    assert.match(h.alerts[0][1], /cambiaron/);
    await h.click('Vaciar portapapeles');
    assert.equal(h.control('Pegar 08:15'), undefined);
  } finally { await h.close(); }
});

test('diary Pegar ahora uses the selected date and Chile time, retaining the first attempt for retry', async (t) => {
  let fail = true;
  const clock = t.mock.method(Date, 'now', () => Date.parse('2026-10-20T00:43:12Z'));
  const h = await clipboardDiary({ commit: async () => { if (fail) throw Error('disk'); } });
  try {
    await h.select([uuid(11), uuid(12)]);
    await h.go('2026-10-22');
    await h.click('Pegar ahora');
    assert.ok(h.control('Pegar ahora'));
    assert.equal(h.alerts.length, 1);
    fail = false;
    clock.mock.mockImplementation(() => Date.parse('2026-10-20T00:45:12Z'));
    await h.click('Pegar ahora');
    assert.deepEqual(h.writes[1], h.writes[0]);
    assert.ok(h.writes[1].every(doc => doc.consumedAt === dates.epochForChileDateTime('2026-10-22', '21:43')));
    assert.equal(h.control('Pegar ahora'), undefined);
    await h.go('2026-10-16');
    await h.select([uuid(11)]);
    await h.click('Mover');
    await h.click('Mover ahora');
    assert.equal(h.writes[2][0].id, uuid(11));
    assert.equal(h.writes[2][0].consumedAt, dates.epochForChileDateTime('2026-10-16', '21:45'));
    assert.equal(h.control('Mover ahora'), undefined);
  } finally { await h.close(); }
});

test('returning to the source during a paste keeps the pending clipboard and preserves any replacement', async () => {
  for (const replace of [false, true]) {
    const gate = deferred();
    const h = await clipboardDiary({ commit: () => gate.promise });
    try {
      await h.select([uuid(11)]);
      await h.go('2026-10-22');
      await h.click('Pegar 08:15');
      await h.go('2026-10-16');
      assert.ok(h.control('Vaciar portapapeles'), 'pending implicit copy stays in the tray when returning to its source');
      assert.equal(h.control('Copiar'), undefined);
      if (replace) {
        await h.select([uuid(12)]);
        await h.click('Mover');
        await h.click('Hora exacta');
      }
      await renderer.act(async () => { gate.resolve(); await tick(); });
      assert.equal(h.writes.length, 1);
      if (replace) {
        assert.ok(h.control('Mover ahora'));
        assert.equal(h.hourSheet().visible, true);
      } else {
        assert.equal(h.control('Vaciar portapapeles'), undefined);
        assert.equal(h.control('Copiar'), undefined);
      }
    } finally { await h.close(); }
  }
});
// --- end BAL-110 carry-on-navigate copy/move ---
