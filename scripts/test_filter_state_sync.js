#!/usr/bin/env node
/**
 * The filter controls and the rows on screen must never disagree.
 *
 * THE REPORTED BUG, AND WHAT IT ACTUALLY WAS
 * Type a keyword that matches nothing into the Costumes search box; the grid
 * empties. Go to Props. Come back. The search box is empty and every filter is
 * empty — and the grid is still empty, with all 87 costumes loaded behind it.
 *
 * The obvious diagnosis is a desync between `state.filterQuery` and the input's
 * value, and it is the wrong one: syncFilterControls() reset the key and
 * filterItems() re-read the control, so the two halves of the search agreed
 * with each other throughout. What had actually happened is that the ROWS were
 * the answer to a filter nothing on screen referred to any more.
 *
 * Costumes and the Wishlist filter on the SERVER (see getFilteredCostumes()),
 * so "no filter is applied" is not something the client can conclude from the
 * rows it already holds — it is a question only a request can answer. And
 * filterItems() declined to ask it: `if (!fromUser) return;` read "no user
 * gesture" as "no filter change", on the stated assumption that the tab's own
 * loader had already been started by the flip. It had not — switchTab() starts
 * no loader for Costumes — so the tab came back holding the empty answer to
 * "zzzz", with nothing left in the page that remembered why. That is also why
 * the empty state could not be told apart from a filter the user had set.
 *
 * WHAT IS ASSERTED HERE
 * The inline client code is EXECUTED, over a fake DOM and a fake server that
 * applies the four filters the way src/routes/costumes.js does, so these are
 * the user's clicks rather than a reading of them:
 *   · the reported sequence puts the rows back;
 *   · every control and the key it feeds agree, in both directions, on every
 *     tab — which is also the check that covers STATUS/FANDOM/BRAND/SIZE and
 *     the VIEW control, the other candidates for the same defect;
 *   · the empty state says which of the two emptinesses it is showing.
 * The rest reads the source, to hold the shape in place: one helper owns every
 * reset, so a control and its key cannot drift apart again.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const client = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log('  ✓ ' + name);
  } else {
    failed++;
    console.log('  ✗ ' + name + (detail ? '\n      ' + detail : ''));
  }
}

function section(title) {
  console.log('\n' + title);
}

// ==========================================================================
// THE HARNESS
// ==========================================================================
// There is no bundler and no module loader: the client is one inline <script>
// in public/index.html. scripts/test_milestone_ladder.js and
// scripts/test_sql_output_crlf.js lift single functions out of it and run them;
// this suite needs switchTab(), filterItems() and both loaders together,
// because the bug lives in the SEQUENCE. So the whole script body is run inside
// one function scope over a fake DOM, and only its one top-level statement —
// init() — is removed, and only so the harness can drive the app itself.

function extractClient() {
  const lines = client.split('\n');
  const start = lines.findIndex(line => line.trim() === '<script>');
  if (start === -1) throw new Error('no inline <script> in public/index.html');
  const end = lines.findIndex((line, i) => i > start && line.indexOf('</script>') !== -1);
  const body = lines.slice(start + 1, end);
  const lastLine = body.map((line, i) => [line, i]).filter(pair => pair[0].trim()).pop();
  if (!lastLine || lastLine[0].trim() !== 'init();') {
    throw new Error('the script tail is not init(); — the harness must be updated');
  }
  body[lastLine[1]] = '/* init() removed: the harness boots the app itself */';
  return body.join('\n');
}

// The smallest DOM the page's own code needs. The one behaviour that matters —
// and the one a naive stub gets wrong — is <select>: emptying its options
// empties its value, which is what stops a filter chosen on one tab from
// surviving under a hidden control on the next.
function makeElement(tag) {
  const el = {
    tagName: tag,
    id: '',
    style: {},
    dataset: {},
    attributes: {},
    textContent: '',
    tabIndex: 0,
    disabled: false,
    childNodes: [],
    listeners: {},
    options: [],
    selectedIndex: -1
  };
  const classes = new Set();
  el.classList = {
    add: name => classes.add(name),
    remove: name => classes.delete(name),
    contains: name => classes.has(name),
    toggle: (name, on) => {
      const want = on === undefined ? !classes.has(name) : !!on;
      if (want) classes.add(name);
      else classes.delete(name);
      return want;
    }
  };
  el.setAttribute = (key, value) => { el.attributes[key] = String(value); };
  el.getAttribute = key => (key in el.attributes ? el.attributes[key] : null);
  el.removeAttribute = key => { delete el.attributes[key]; };
  el.appendChild = child => {
    el.childNodes.push(child);
    // A <select>'s value is the value of its selected <option>, so the option
    // list has to be tracked — that is the whole reason syncFilterControls()
    // rebuilding the options also clears the selection.
    if (tag === 'select' && child && child.tagName === 'option') {
      el.options.push(child);
      if (el.selectedIndex === -1) el.selectedIndex = 0;
    }
    return child;
  };
  el.removeChild = child => { el.childNodes = el.childNodes.filter(c => c !== child); };
  el.addEventListener = (type, fn) => { (el.listeners[type] = el.listeners[type] || []).push(fn); };
  el.removeEventListener = () => {};
  el.dispatchEvent = () => true;
  el.focus = () => {};
  el.click = () => {};
  el.closest = () => null;
  el.matches = () => false;
  el.scrollIntoView = () => {};
  el.remove = () => {};
  el.querySelector = () => null;
  el.querySelectorAll = () => [];
  el.getBoundingClientRect = () => ({ top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html || ''; },
    set(value) {
      el._html = String(value);
      el.childNodes = [];
      if (tag === 'select') {
        el.options = [];
        el.selectedIndex = -1;
      }
    }
  });
  Object.defineProperty(el, 'value', {
    get() {
      if (tag === 'select') {
        const option = el.options[el.selectedIndex];
        return option ? option.value : '';
      }
      return el._value === undefined ? '' : el._value;
    },
    set(value) {
      if (tag === 'select') {
        el.selectedIndex = el.options.findIndex(o => o.value === String(value));
        return;
      }
      el._value = String(value);
    }
  });
  return el;
}

// renderEmptyState() builds nodes rather than an HTML string, so the copy is
// read back off the tree instead of out of innerHTML.
function gridText(el) {
  return (el.innerHTML || '') + el.childNodes.map(node =>
    (node.textContent || '') + (node.childNodes ? gridText(node) : '')).join(' ');
}

const TAB_NAMES = ['costumes', 'props', 'lenses', 'makers', 'wishlist', 'lists', 'settings'];
const FILTER_CONTROLS = [
  ['search-input', 'filterQuery'],
  ['status-filter', 'filterStatus'],
  ['fandom-filter', 'filterFandom'],
  ['brand-filter', 'filterBrand'],
  ['size-filter', 'filterSize']
];
const ELEMENT_IDS = [
  'tab-costumes', 'tab-props', 'tab-lenses', 'tab-makers', 'tab-wishlist', 'tab-lists',
  'tab-settings', 'filter-bar', 'tabs-nav', 'boot-splash', 'screen-dashboard',
  'view-mode', 'clear-filters', 'field-status', 'field-search', 'field-fandom',
  'field-brand', 'field-size', 'field-clear', 'field-view',
  'costumes-grid', 'wishlist-grid', 'props-grid', 'lenses-grid', 'makers-grid',
  'pager-costumes', 'pager-wishlist', 'pager-props', 'pager-lenses', 'pager-makers'
].concat(FILTER_CONTROLS.map(pair => pair[0]));

function boot(responder) {
  const registry = new Map();
  const tabButtons = TAB_NAMES.map(name => {
    const button = makeElement('button');
    button.className = 'tab-btn';
    button.dataset.tab = name;
    button.attributes['data-tab'] = name;
    return button;
  });
  // The right TAG per control, because two behaviours depend on it: a <select>'s
  // value comes from its options, and innerHTML = '' drops them.
  const SELECT_IDS = ['status-filter', 'fandom-filter', 'brand-filter', 'size-filter', 'view-mode'];
  ELEMENT_IDS.forEach(id => {
    const tag = id === 'search-input' ? 'input' : (SELECT_IDS.indexOf(id) !== -1 ? 'select' : 'div');
    const el = makeElement(tag);
    el.id = id;
    registry.set(id, el);
  });

  // #view-mode's options are MARKUP, not code — no function builds them — so
  // they are lifted out of the page's own <select> rather than invented here. A
  // harness that gave it a different set would be testing a different control.
  const viewMarkup = client.match(/<select[^>]*id="view-mode"[\s\S]*?<\/select>/);
  if (!viewMarkup) throw new Error('no #view-mode in the markup');
  const viewSelect = registry.get('view-mode');
  (viewMarkup[0].match(/<option value="([^"]+)"/g) || []).forEach(option => {
    const el = makeElement('option');
    el.value = option.match(/value="([^"]+)"/)[1];
    viewSelect.appendChild(el);
  });

  const document = {
    getElementById: id => registry.get(id) || null,
    createElement: tag => makeElement(tag),
    createDocumentFragment: () => makeElement('#fragment'),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
    createComment: text => ({ nodeType: 8, textContent: String(text) }),
    importNode: node => node,
    adoptNode: node => node,
    querySelectorAll: sel => (sel === '.tab-btn' ? tabButtons : []),
    querySelector: sel => {
      const match = /^\.tab-btn\[data-tab="([a-z]+)"\]$/.exec(sel);
      if (match) return tabButtons.find(b => b.dataset.tab === match[1]) || null;
      return sel === '.tab-btn' ? tabButtons[0] : null;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    body: makeElement('body'),
    documentElement: makeElement('html'),
    cookie: ''
  };

  const storage = new Map();
  const window = {
    location: { hash: '#costumes' },
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key)
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    cosplayCms: null,
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    scrollTo: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' })
  };
  window.window = window;

  const requests = [];
  const scope = {
    document, window, console,
    location: window.location,
    history: { replaceState: () => {}, pushState: () => {}, back: () => {} },
    localStorage: window.localStorage,
    navigator: { userAgent: 'node', language: 'en-US' },
    // api() is the page's own and is NOT mocked: it is what loadCostumes() calls,
    // and stubbing it would stub the very code path the bug lives in.
    fetch: async url => {
      const target = String(url);
      requests.push(target);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => 'application/json' },
        json: async () => responder(target),
        text: async () => JSON.stringify(responder(target)),
        blob: async () => ({})
      };
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    URLSearchParams, URL,
    Blob: class {}, FormData: class {}, FileReader: class {}, Image: class {},
    crypto: { randomUUID: () => 'uuid' },
    btoa: value => Buffer.from(String(value), 'binary').toString('base64'),
    atob: value => Buffer.from(String(value), 'base64').toString('binary'),
    alert: () => {}, confirm: () => true, prompt: () => null,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    matchMedia: window.matchMedia,
    Event: class { constructor(type) { this.type = type; } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }
  };
  scope.globalThis = scope;

  const wanted = [
    'state', 'switchTab', 'filterItems', 'clearCostumeFilters', 'syncFilterControls',
    'resetFilterControls', 'filterStamp', 'loadCostumes', 'loadWishlist',
    'getFilteredCostumes', 'costumeEmptyState', 'hasActiveCostumeFilters',
    'currentView', 'GRID_VIEWS', 'syncViewControl', 'showDashboard'
  ];
  // eslint-disable-next-line no-new-func
  const factory = new Function('__scope__',
    'with (__scope__) {\n' + extractClient() + '\nreturn { '
      + wanted.join(', ') + ' };\n}');
  return { app: factory(scope), registry, requests, tabButtons };
}

// ==========================================================================
// THE FIXTURE
// ==========================================================================
// Three costumes, unlike each other in every dimension the four filters narrow
// on, so "the filter came back" cannot be confused with "the filter is still
// applied to something".
const FIXTURE = [
  { id: 'c-1', character: 'Sailor Moon', fandom: 'Sailor Moon', brand: 'Cosplay Project', size: 'M', status: 'IN_POSSESSION', buyPrice: '350000' },
  { id: 'c-2', character: 'Vegeta', fandom: 'Dragon Ball', brand: 'Cosplay Project', size: 'L', status: 'ON_RENT', buyPrice: '420000' },
  { id: 'c-3', character: 'Zero', fandom: 'Megaman', brand: 'Handmade', size: 'M', status: 'IN_POSSESSION', buyPrice: '280000' }
];

// The four filters applied the way src/routes/costumes.js applies them, so a
// request the client builds wrongly produces a wrongly-filtered answer here and
// these assertions fail for the reason the user would have seen.
function fakeServer(url) {
  if (!/^\/api\/costumes/.test(url)) {
    return { settings: {}, brands: [], fandoms: [], makers: [], allowlist: [], versions: [], notifications: [] };
  }
  const query = new URL(url, 'http://harness.invalid').searchParams;
  let rows = FIXTURE.slice();
  const search = query.get('search');
  if (search) {
    rows = rows.filter(row =>
      [row.character, row.fandom, row.brand].some(field =>
        String(field).toLowerCase().indexOf(search.toLowerCase()) !== -1));
  }
  ['status', 'fandom', 'brand', 'size'].forEach(key => {
    const wanted = query.get(key);
    if (wanted) rows = rows.filter(row => row[key] === wanted);
  });
  return {
    costumes: rows,
    totalCount: rows.length,
    page: Number(query.get('page')) || 1,
    limit: 25,
    totalPages: 1,
    statusCounts: {},
    totals: null
  };
}

// filterItems() debounces a user-typed search by 250ms, so `settled` means the
// debounce has been given its chance to fire. Only needed after a call with
// fromUser = true: a tab flip refetches on the spot and owes nothing to a timer,
// and forty-two tab pairs waited out for nothing is most of a minute of suite.
function settle() {
  return new Promise(resolve => setTimeout(resolve, 320));
}

// Enough turns of the event loop for the loaders' own awaits to land.
function drain() {
  return new Promise(resolve => {
    let turns = 0;
    const step = () => (++turns < 8 ? setImmediate(step) : resolve());
    step();
  });
}

function controlOf(registry, id) {
  const el = registry.get(id);
  if (!el) throw new Error('the harness has no #' + id);
  return el;
}

// The requests made since a mark, so a load's own trailing refetch of another
// tab (loadCostumes() refreshes the Wishlist) cannot be mistaken for this one.
function requestsSince(requests, mark) {
  return requests.slice(mark);
}

// The Costumes tab's own list requests. loadWishlist() asks for the SAME
// endpoint with status=WISHLIST as its FIRST parameter, and loadCostumes()
// refreshes the Wishlist as its last act, so a raw request list mixes the two
// tabs together and a costume assertion would read the wishlist's parameters.
function costumeRequests(urls) {
  return urls.filter(url => url.indexOf('/api/costumes?') === 0 && url.indexOf('/api/costumes?status=WISHLIST') !== 0);
}

// What a tab's rows were fetched under, tolerant of the record not existing at
// all: on the code this suite guards, state.servedFilters does not exist, and a
// harness that threw on it would report a missing symbol instead of the empty
// grid the user actually saw.
function servedUnder(app, tab) {
  return ((app.state.servedFilters || {})[tab]);
}

// A request's parameters, read the way the server reads them. Matching on the
// raw URL instead would have this suite assert on URLSearchParams' choice of
// '+' for a space, which is not the property under test.
function queryOf(url) {
  return new URL(url, 'http://harness.invalid').searchParams;
}

async function main() {
  section("1. The harness runs the page's own client code");
  const { app, registry, requests } = boot(fakeServer);
  check('the inline script was found, and init() was its only top-level call', true);
  check('switchTab() and filterItems() came out of the page, not the harness',
    typeof app.switchTab === 'function' && typeof app.filterItems === 'function');
  check('state.servedFilters exists — what the loaded rows were fetched under',
    !!app.state.servedFilters && typeof app.state.servedFilters === 'object');
  check('it starts EMPTY: absent means "never loaded", which is a different thing',
    Object.keys(app.state.servedFilters || {}).length === 0,
    JSON.stringify(app.state.servedFilters));

  // The boot path, in the order init() uses it: showDashboard() gives the filter
  // bar its display rules and its options, then the tab's own loader fills the
  // grid. Without the first half the #status-filter <select> would hold no
  // <option>s at all and a selection could not be made — a harness that cannot
  // express the bug is not a test of it.
  app.showDashboard();
  await app.loadCostumes();
  await settle();
  check('the boot path populated the status filter with its own options',
    controlOf(registry, 'status-filter').options.length > 1,
    String(controlOf(registry, 'status-filter').options.length));
  check('the first load put the whole fixture on screen',
    app.state.costumes.length === FIXTURE.length, String(app.state.costumes.length));
  check('and stamped itself as served with no filter at all',
    servedUnder(app, 'costumes') === app.filterStamp(),
    JSON.stringify(servedUnder(app, 'costumes')));

  section('2. The reported sequence, click for click');
  // 1. On Costumes, a keyword that matches nothing.
  controlOf(registry, 'search-input').value = 'zzzz';
  app.filterItems(true);
  await settle();
  check('the grid emptied, as it should — the search really was applied',
    app.state.costumes.length === 0, String(app.state.costumes.length));
  check('the request carried the term',
    costumeRequests(requests).some(url => queryOf(url).get('search') === 'zzzz'),
    requests.slice(-3).join(' | '));
  check('and the grid says so in words, rather than looking broken',
    /Nothing matches these filters/.test(gridText(controlOf(registry, 'costumes-grid'))),
    gridText(controlOf(registry, 'costumes-grid')).slice(0, 140));

  // 2. Out to another tab.
  app.switchTab('props');
  await drain();
  check('the search box was cleared on the way out',
    controlOf(registry, 'search-input').value === '');
  check('and nothing is left applied on this tab',
    app.state.filterQuery === '');
  // The state that is about to be wrong: the rows still on the Costumes tab are
  // the answer to "zzzz", and nothing on screen says so any more.
  check('while the rows on the other tab are still the answer to "zzzz"',
    servedUnder(app, 'costumes') !== app.filterStamp(),
    JSON.stringify(servedUnder(app, 'costumes')));

  // 3. And back. THIS IS THE BUG: without the fix, the grid is still empty here.
  app.switchTab('costumes');
  await drain();
  check('every costume is back on the Costumes tab',
    app.state.costumes.length === FIXTURE.length, String(app.state.costumes.length));
  check('the box is still empty, so it agrees with what is applied',
    controlOf(registry, 'search-input').value === '' && app.state.filterQuery === '');
  check('the grid is drawn, and the first costume is on it',
    gridText(controlOf(registry, 'costumes-grid')).indexOf('Sailor Moon') !== -1);
  check('and it makes no claim about a filter that is not there',
    /Nothing matches these filters/.test(gridText(controlOf(registry, 'costumes-grid'))) === false);
  check('the refetch was actually made, unfiltered',
    costumeRequests(requests).some(url => url.indexOf('/api/costumes?') === 0 &&
      !queryOf(url).get('search') && !queryOf(url).get('status') &&
      !queryOf(url).get('fandom') && !queryOf(url).get('brand') && !queryOf(url).get('size')),
    requests.slice(-3).join(' | '));
  check('the stamp now describes what is on screen',
    servedUnder(app, 'costumes') === app.filterStamp());

  section('3. Every control and its key agree, both ways, on every tab');
  // The property the report asks for, stated once and walked: a control and the
  // key its filter reads are ONE value, and this is what says so after a tab
  // switch. Checked on the live page state rather than on the source, so a
  // reset that clears one half and forgets the other fails right here.
  const outOfStep = () => FILTER_CONTROLS
    .filter(pair => app.state[pair[1]] !== controlOf(registry, pair[0]).value)
    .map(pair => pair[1]);
  for (const from of TAB_NAMES) {
    for (const to of TAB_NAMES) {
      if (from === to) continue;
      app.switchTab(from);
      await drain();
      app.switchTab(to);
      await drain();
      const leaving = outOfStep();
      check(from + ' → ' + to + ': all five controls agree with their keys',
        leaving.length === 0, 'out of step: ' + leaving.join(', '));
      // The direction the report was written about: coming back is the one that
      // used to leave the rows behind, so it is checked for the stamp too.
      app.switchTab(from);
      await drain();
      const returning = outOfStep();
      check(from + ' → ' + to + ' → ' + from + ': still in step, and the rows match',
        returning.length === 0 &&
        servedUnder(app, 'costumes') === app.filterStamp(),
        'out of step: ' + returning.join(', ') +
        '; served ' + JSON.stringify(servedUnder(app, 'costumes')) +
        ' vs ' + JSON.stringify(app.filterStamp()) +
        '; rows ' + app.state.costumes.length);
    }
  }

  section('4. STATUS, FANDOM, BRAND and SIZE: the same class of bug');
  // Each is set the way a user sets it, then flipped away from and back to.
  const CASES = [
    { key: 'status', control: 'status-filter', value: 'IN_POSSESSION', expect: ['c-1', 'c-3'] },
    { key: 'fandom', control: 'fandom-filter', value: 'Dragon Ball', expect: ['c-2'] },
    { key: 'brand', control: 'brand-filter', value: 'Handmade', expect: ['c-3'] },
    { key: 'size', control: 'size-filter', value: 'L', expect: ['c-2'] }
  ];
  for (const testCase of CASES) {
    const stateKey = 'filter' + testCase.key[0].toUpperCase() + testCase.key.slice(1);
    // Onto Costumes first, which is also what puts that tab's own <option>s back
    // into the status dropdown — the Wishlist has no status dimension, and
    // syncFilterControls() empties a control it is hiding.
    app.switchTab('costumes');
    await drain();
    await app.loadCostumes();
    await drain();
    let mark = requests.length;

    controlOf(registry, testCase.control).value = testCase.value;
    app.filterItems(true);
    await settle();
    check('a ' + testCase.key + ' selection narrows the grid to the rows it names',
      app.state.costumes.map(row => row.id).join(',') === testCase.expect.join(','),
      app.state.costumes.map(row => row.id).join(',') + ' — wanted ' + testCase.expect.join(','));
    check('and the request carried it',
      costumeRequests(requestsSince(requests, mark))
        .some(url => queryOf(url).get(testCase.key) === testCase.value),
      requestsSince(requests, mark).join(' | '));
    check('the control and its key agree while it is applied',
      controlOf(registry, testCase.control).value === testCase.value &&
      app.state[stateKey] === testCase.value);

    app.switchTab('props');
    await drain();
    check('the ' + testCase.key + ' control AND its key are cleared on the way out',
      controlOf(registry, testCase.control).value === '' && app.state[stateKey] === '',
      JSON.stringify([controlOf(registry, testCase.control).value, app.state[stateKey]]));

    mark = requests.length;
    app.switchTab('costumes');
    await drain();
    check('the whole collection is back after ' + testCase.key + ' → away → back',
      app.state.costumes.length === FIXTURE.length,
      testCase.key + ' left ' + app.state.costumes.length + ' rows');
    check('the refetch named no ' + testCase.key,
      costumeRequests(requestsSince(requests, mark))
        .every(url => !queryOf(url).get(testCase.key)),
      requestsSince(requests, mark).join(' | '));
  }

  section('5. A tab that filters in the browser does not refetch');
  // Props, Lenses and Makers filter over rows they already hold, so a flip that
  // clears the controls costs a redraw and nothing more. This is the guard
  // against the opposite over-correction: refetching on every flip would turn a
  // tab switch into a request storm, which is what the 250ms debounce exists to
  // prevent on the search box.
  await app.loadCostumes();
  await settle();
  const mark = requests.length;
  for (const tab of ['props', 'lenses', 'makers', 'costumes', 'wishlist']) {
    app.switchTab(tab);
    await drain();
  }
  check('five flips with nothing applied made no request at all',
    requestsSince(requests, mark).length === 0, requestsSince(requests, mark).join(' | '));

  section('6. A page number is not thrown away by looking away');
  // The reason `!fromUser` returned early in the first place, and it was a good
  // one: a flip is not a page change. It is preserved — the refetch a flip can
  // now cause asks for the page the reader was on. Asserted on the REQUEST
  // rather than on pager.page, because the fixture is three rows on one page and
  // renderPager() would clamp a page 3 the envelope does not have. The Costumes
  // tab specifically, because the filters under test are its own.
  app.switchTab('costumes');
  await drain();
  await app.loadCostumes();
  await drain();
  controlOf(registry, 'search-input').value = 'zzzz';
  app.filterItems(true);
  await settle();
  let pageMark = requests.length;
  app.state.pager.costumes.page = 3;
  controlOf(registry, 'search-input').value = 'vegeta';
  app.filterItems(true);
  await settle();
  check('a real edit to a control moves to page 1 — page 3 of the old set is meaningless',
    costumeRequests(requestsSince(requests, pageMark)).some(url => url.indexOf('page=1&') !== -1) &&
    app.state.pager.costumes.page === 1,
    app.state.pager.costumes.page + ' — ' + requestsSince(requests, pageMark).join(' | '));

  app.state.pager.costumes.page = 3;
  pageMark = requests.length;
  app.switchTab('props');
  await drain();
  app.switchTab('costumes');
  await drain();
  check('a flip that only cleared the filter refetches the page the reader was on',
    costumeRequests(requestsSince(requests, pageMark)).some(url => url.indexOf('page=3&') !== -1),
    requestsSince(requests, pageMark).join(' | '));

  section('7. The two empty states are distinguishable');
  // A filter the user set and a filter that is not there any more both draw an
  // empty grid. Only one of them is a thing the reader can undo from the grid.
  controlOf(registry, 'search-input').value = 'zzzz';
  app.filterItems(true);
  await settle();
  const filteredEmpty = app.costumeEmptyState();
  check('with a filter applied, the copy says what to do about it',
    /filters/i.test(filteredEmpty.title + ' ' + filteredEmpty.text),
    JSON.stringify(filteredEmpty));
  check('and the grid is showing that copy, not the empty-collection one',
    /Nothing matches these filters/.test(gridText(controlOf(registry, 'costumes-grid'))),
    gridText(controlOf(registry, 'costumes-grid')).slice(0, 140));

  app.clearCostumeFilters();
  await settle();
  const bareEmpty = app.costumeEmptyState();
  check('with nothing applied, the copy says the collection is empty instead',
    /Add your first costume/.test(bareEmpty.text), JSON.stringify(bareEmpty));
  check('and the two are not the same sentence',
    filteredEmpty.title !== bareEmpty.title && filteredEmpty.text !== bareEmpty.text);
  check('the Clear button also puts the whole collection back, not just the box',
    app.state.costumes.length === FIXTURE.length, String(app.state.costumes.length));
  check('an unfiltered empty grid is therefore unreachable while a filter is set —',
    !(app.state.costumes.length === 0 && app.hasActiveCostumeFilters() === false),
    'the "no costumes yet" copy would be shown over a filter the user can see');

  section('8. One helper owns every reset');
  // The shape of the fix, held in place. A control and the key it feeds are one
  // value; a second writer is how the two halves drift apart again, and the
  // counts below are what make a second writer visible.
  check('resetFilterControls() clears the DOM and the five keys together',
    /function resetFilterControls\(\) \{[\s\S]*?'search-input', 'status-filter', 'fandom-filter', 'brand-filter', 'size-filter'[\s\S]*?state\.filterQuery = '';[\s\S]*?state\.filterStatus = '';[\s\S]*?state\.filterFandom = '';[\s\S]*?state\.filterBrand = '';[\s\S]*?state\.filterSize = '';[\s\S]*?\n {4}\}/.test(client));
  const syncBody = client.match(/function syncFilterControls\(\) \{[\s\S]*?\n {4}\}/);
  check('syncFilterControls() resets through it rather than assigning the keys itself',
    !!syncBody && /resetFilterControls\(\);/.test(syncBody[0]) &&
    !/state\.filter(Query|Status|Fandom|Brand|Size) = '';/.test(syncBody[0]),
    'syncFilterControls() writes the keys itself');
  const clearBody = client.match(/function clearCostumeFilters\(\) \{[\s\S]*?\n {4}\}/);
  check('the Clear button resets through it too',
    !!clearBody && /resetFilterControls\(\);/.test(clearBody[0]) &&
    !/\.value = '';/.test(clearBody[0]),
    'clearCostumeFilters() writes the controls itself');
  // Only two functions may assign these keys at all: filterItems() reading the
  // five controls, and resetFilterControls() clearing them. syncFilterControls()
  // used to be the second writer of the keys without touching the controls.
  // Anchored to the start of a line so the prose in resetFilterControls()'s own
  // doc comment, which quotes the assignment it exists to prevent, is not
  // counted as a writer.
  const keyWrites = (client.match(/^ {6,}state\.filter(Query|Status|Fandom|Brand|Size) = /gm) || []);
  const keyClears = (client.match(/^ {6,}state\.filter(Query|Status|Fandom|Brand|Size) = '';/gm) || []);
  check('all five keys are written in exactly two places: five reads and five clears',
    keyWrites.length === 10 && keyClears.length === 5,
    keyWrites.length + ' writes, ' + keyClears.length + ' of them empty');
  check('the five reads are the five controls, one each',
    (client.match(/state\.filter(Query|Status|Fandom|Brand|Size) = (collapseSpaces\()?document\.getElementById/g) || []).length === 5,
    'a key is no longer read from its own control');

  section('9. The stale rows are what the check is made of');
  check('filterItems() compares the live filters against the served stamp',
    /const served = state\.servedFilters\[state\.currentTab\];[\s\S]*?const stale = served !== undefined && served !== filterStamp\(\);/.test(client));
  check('and it is the no-gesture path that takes it, not only the user path',
    /if \(!fromUser && !stale\)/.test(client));
  check('the stamp is taken BEFORE the await, or a slow response would certify itself',
    /const served = filterStamp\(\);[\s\S]{0,400}try \{[\s\S]{0,900}await api\('\/api\/costumes\?/.test(client));
  check('both server-filtered loaders write the stamp once a response has landed',
    (client.match(/state\.servedFilters\.(costumes|wishlist) = served;/g) || []).length === 2);
  check('nothing else writes a stamp — the record has one owner per loader',
    (client.match(/^ {8,}state\.servedFilters\.\w+ = served;/gm) || []).length === 2,
    (client.match(/servedFilters\.\w+ =/g) || []).join(' '));
  check('the old "no user gesture, nothing to do" return is gone',
    !/if \(!fromUser\) \{\s*\n\s*if \(state\.searchTimer\)/.test(client));

  section('10. The View control is not disturbed');
  // #view-mode is one shared control over four per-tab preferences, and it was
  // a recent fix of exactly the "control disagrees with what it controls" kind
  // (scripts/test_view_control_sync.js). It is in the same switchTab() call
  // path, so it is re-checked here — executed, not read.
  app.switchTab('props');
  await drain();
  app.GRID_VIEWS.props = 'list';
  app.syncViewControl();
  check('a per-tab view preference still follows the tab',
    controlOf(registry, 'view-mode').value === 'list' && app.currentView('props') === 'list',
    JSON.stringify([controlOf(registry, 'view-mode').value, app.currentView('props')]));
  app.switchTab('lenses');
  await drain();
  check('and Props\' preference is not left showing over the Lenses grid',
    controlOf(registry, 'view-mode').value === app.currentView('lenses'),
    JSON.stringify([controlOf(registry, 'view-mode').value, app.currentView('lenses')]));
  app.switchTab('costumes');
  await drain();
  check('and the costume grid is still drawn in its own view',
    controlOf(registry, 'view-mode').value === app.currentView('costumes'));
  const filterBody = client.match(/function filterItems\([^)]*\) \{[\s\S]*?\n {4}\}/);
  check('filterItems() still does not write #view-mode to a literal',
    !!filterBody && !/view-mode[^;]*=\s*'card'/.test(filterBody[0]));
  check('switchTab() still syncs the view control on every flip',
    /syncViewControl\(\);/.test(client.match(/function switchTab\(tab, opts\) \{[\s\S]*?\n {4}\}/)[0]));
}

main().then(() => {
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch(error => {
  console.log('\n  ✗ the harness itself failed: ' + error.stack);
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(1);
});
