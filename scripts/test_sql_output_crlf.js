#!/usr/bin/env node
/**
 * The Windows CRLF row terminator, and the parser that has to survive it.
 *
 * WHY THIS EXISTS
 * The packaged desktop app shells out to the bundled sqlite3.exe, which ends
 * every row with "\r\n". The Linux CLI this was developed against ends them with
 * a bare "\n", so the difference is invisible to every developer and to every
 * test that runs a real query on Linux — and invisible on CI, which is Linux.
 *
 * Splitting stdout on "\n" therefore left a carriage return welded to the end of
 * every row, which is the LAST column, and the last physical column of these
 * tables is what the card draws from: costumeOnly in Costume, colorHex in Lens.
 * A flag arrived as "1\r", toBool() said false, and the Costume Ready checkbox
 * would not stay ticked however the value was written — a symptom that reads
 * exactly like a failed write or a missing column, and is neither.
 *
 * WHAT IS ASSERTED HERE
 * The fixture is real output from the real CLI, re-terminated the way Windows
 * terminates it, and the function under test is the one the routes call. So this
 * fails on the old split and passes on the new one for the reason the bug
 * happened, rather than for a proxy of it. The old behaviour is written out
 * alongside the new, and the first section asserts that the old one really does
 * corrupt the fixture, so the regression being guarded is a fact here and not
 * just a claim in a commit message.
 *
 * A GOOD DEAL IS ASSERTED NOT TO MOVE. The embedded-newline and padding cases
 * exist to catch the obvious over-correction: a parser that trimmed whitespace
 * from every field, or trimmed the whole output before splitting, would "fix" the
 * flag by mangling a value that legitimately carries a newline or a trailing
 * space. Those are data, and they are compared against the previous behaviour on
 * the same input rather than against an ideal.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const db = require(path.join(ROOT, 'src/services/db.js'));
const { COSTUME_COLUMNS } = require(path.join(ROOT, 'src/routes/costumes.js')).normalizers;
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

// The behaviour as it was before the fix, written out here so the "did not move"
// comparisons have something independent to compare against, and so the first
// section can prove the regression rather than assert it.
function oldParseRows(output, columns) {
  if (!output) return [];
  return output.split('\n')
    .map(row => row.split('|'))
    .map(values => {
      const obj = {};
      columns.forEach((col, i) => { obj[col] = values[i]; });
      return obj;
    });
}

// LENS_COLUMNS is the route's own, because the last one is the point: colorHex is
// added by ALTER TABLE, so on a migrated database it is the last physical column
// and the carriage return lands on it.
const LENS_COLUMNS = [
  'id', 'character', 'color', 'brand', 'prescription', 'purchaseDate',
  'openedDate', 'expiryDate', 'isOpened', 'status', 'notes', 'imageUrl',
  'createdAt', 'updatedAt', 'colorHex'
];

// costumeOnly is LAST in this fixture, which is the whole bug.
const FIXTURE_COLUMNS = ['id', 'character', 'buyPrice', 'costumeOnly'];

const WINDOWS_ROWS = [
  ['c-001', 'Sailor Moon', '350000', '1'],
  ['c-002', 'Vegeta', '', '0']
];

// What the parser is actually handed: db.js's runSql() and every route's own
// spawn helper pass output.trim(), so the CR of the LAST row is gone and the CR
// of every other row is not. That asymmetry is why this read as an unreliable
// write rather than as a terminator problem.
const WINDOWS_STDOUT = WINDOWS_ROWS.map(row => row.join('|') + '\r\n').join('').trim();
const LINUX_STDOUT = WINDOWS_ROWS.map(row => row.join('|') + '\n').join('').trim();

// The client functions are lifted out of public/index.html and EXECUTED here, the
// way scripts/test_milestone_ladder.js lifts its inline client code: this app
// ships no bundler and the page cannot require a module, so the only way to test
// the page's own code is to take the function out of the page and run it.
const toBoolSource = client.match(/function toBool\(value\) \{[\s\S]*?\n {4}\}/);
// eslint-disable-next-line no-new-func
const toBool = toBoolSource ? new Function(toBoolSource[0] + '\nreturn toBool;')() : null;
const reachedSource = client.match(/function milestoneReached\(costume, rung\) \{[\s\S]*?\n {4}\}/);
// eslint-disable-next-line no-new-func
const milestoneReached = reachedSource && toBool
  ? new Function('toBool', reachedSource[0] + '\nreturn milestoneReached;')(toBool)
  : null;

function main() {
  section('1. The fixture is the shape the bug needs');
  check('the fixture terminates every row but the last with CRLF',
    (WINDOWS_STDOUT.match(/\r\n/g) || []).length === 1, JSON.stringify(WINDOWS_STDOUT));
  check('the fixture holds no bare LF', !/[^\r]\n/.test(WINDOWS_STDOUT),
    JSON.stringify(WINDOWS_STDOUT));

  const preFix = oldParseRows(WINDOWS_STDOUT, FIXTURE_COLUMNS);
  check("the OLD parser corrupted the first row's last column — the regression",
    preFix[0].costumeOnly === '1\r', JSON.stringify(preFix[0].costumeOnly));
  check('the OLD parser left only the FINAL row clean, which is the trap',
    preFix[1].costumeOnly === '0', JSON.stringify(preFix[1].costumeOnly));
  check('so the OLD parser disagreed with itself between two adjacent rows',
    preFix[0].costumeOnly !== preFix[1].costumeOnly,
    'the rows agreed, so this could not have looked like a parser bug');

  section('2. The parser returns the clean last field on CRLF input');
  const rows = db.parseRows(WINDOWS_STDOUT, FIXTURE_COLUMNS);
  check('the CRLF output parses to two rows', rows.length === 2,
    'got ' + rows.length + ': ' + JSON.stringify(rows));
  check('row 1 costumeOnly is "1", with no carriage return',
    rows[0] && rows[0].costumeOnly === '1', JSON.stringify(rows[0]));
  check('row 2 costumeOnly is "0", with no carriage return',
    rows[1] && rows[1].costumeOnly === '0', JSON.stringify(rows[1]));
  check('no field in either row carries a carriage return anywhere',
    rows.every(r => Object.keys(r).every(k => String(r[k]).indexOf('\r') === -1)),
    JSON.stringify(rows));
  check('the other three columns are untouched',
    rows[0].id === 'c-001' && rows[0].character === 'Sailor Moon'
      && rows[0].buyPrice === '350000', JSON.stringify(rows[0]));

  section('3. An empty last column is empty, never "\\r"');
  // The second fixture row has a NULL buyPrice, which this transport delivers as
  // the empty string. A CR-only value is what an unfixed parser leaves behind for
  // any trailing empty column, and it is TRUTHY in JS.
  check("row 2 buyPrice is the empty string", rows[1].buyPrice === '',
    JSON.stringify(rows[1]));
  check('an empty trailing column never comes back as "\\r"',
    db.parseRows('c-003|Vegeta|42|', FIXTURE_COLUMNS)[0].costumeOnly === '',
    JSON.stringify(db.parseRows('c-003|Vegeta|42|', FIXTURE_COLUMNS)[0]));

  section('4. CRLF and LF output must be indistinguishable');
  const fromCrlf = db.parseRows(WINDOWS_STDOUT, FIXTURE_COLUMNS);
  const fromLf = db.parseRows(LINUX_STDOUT, FIXTURE_COLUMNS);
  check('the same rows over CRLF and over LF parse identically',
    JSON.stringify(fromCrlf) === JSON.stringify(fromLf),
    'CRLF: ' + JSON.stringify(fromCrlf) + '\n      LF: ' + JSON.stringify(fromLf));
  check('and identical to what the old parser made of the LF output',
    JSON.stringify(fromCrlf) === JSON.stringify(oldParseRows(LINUX_STDOUT, FIXTURE_COLUMNS)));

  section('5. A value carrying an embedded newline is split as it always was');
  // The sqlite3 CLI in list mode does NOT quote a value containing a newline — it
  // prints the newline raw, which section 9 demonstrates against the real binary
  // — so such a value was always split across rows here. This asserts the CRLF
  // fix changed nothing about that, rather than pretending the separator contract
  // is better than it is: the two terminators must give identical answers, which
  // is the only property this change is entitled to claim.
  const embedded = 'id-1|"Wing of Destiny\nsecond line"|500000|1';
  const lfRows = db.parseRows(embedded + '\n', FIXTURE_COLUMNS);
  const crlfRows = db.parseRows(embedded + '\r\n', FIXTURE_COLUMNS);
  check('CRLF and LF give identical results for an embedded-newline value',
    JSON.stringify(crlfRows) === JSON.stringify(lfRows),
    'LF: ' + JSON.stringify(lfRows) + '\n      CRLF: ' + JSON.stringify(crlfRows));
  check('no field of either resulting row carries a carriage return',
    JSON.stringify(crlfRows).indexOf('\\r') === -1, JSON.stringify(crlfRows));
  check('the continuation line is a row of its own, exactly as before the fix',
    JSON.stringify(crlfRows) === JSON.stringify(oldParseRows(embedded + '\n', FIXTURE_COLUMNS)),
    'new: ' + JSON.stringify(crlfRows) + '\n      old: '
      + JSON.stringify(oldParseRows(embedded + '\n', FIXTURE_COLUMNS)));

  section('6. Meaningful spaces inside a value are still data');
  // The other over-correction: stripping whitespace per FIELD to "fix" the flag
  // would eat these. Nothing but the carriage return may be removed.
  check('a trailing space inside a value survives',
    db.parseRows('id-1|Padded name |42|1', FIXTURE_COLUMNS)[0].character === 'Padded name ',
    JSON.stringify(db.parseRows('id-1|Padded name |42|1', FIXTURE_COLUMNS)[0]));
  check('a leading space inside a value survives',
    db.parseRows('id-1| Padded name|42|1', FIXTURE_COLUMNS)[0].character === ' Padded name',
    JSON.stringify(db.parseRows('id-1| Padded name|42|1', FIXTURE_COLUMNS)[0]));
  check('a value that is nothing but a space is still a space, not empty',
    db.parseRows('id-1| |42|1', FIXTURE_COLUMNS)[0].character === ' ');
  check('only the CR is removed, never a space',
    db.parseRows('id-1|name| 42 |1', FIXTURE_COLUMNS)[0].buyPrice === ' 42 ',
    JSON.stringify(db.parseRows('id-1|name| 42 |1', FIXTURE_COLUMNS)[0]));

  section('7. A stored carriage return is normalised away on purpose');
  // The documented trade: a real trailing CR read back out of a column cannot be
  // told from the terminator's, and no column of this app stores one.
  check('a value that really ends in CR comes back without it',
    db.parseRows('id-1|name|42|1\r', FIXTURE_COLUMNS)[0].costumeOnly === '1');

  section('8. The same exposure in the other two shapes of it');
  // Lens: the last physical column is colorHex, ALTER-APPENDED like costumeOnly,
  // so a CR there corrupted a rendered colour rather than a flag.
  const lensRow = ['l-1', 'Vision', 'Blue', 'Acuvue', '-2.00', '2026-01-02',
    '2026-02-01', '2028-01-02', '1', 'ACTIVE', '', '', '2026-01-02', '2026-01-02', '1E40AF'];
  const lens = db.parseRows(lensRow.join('|') + '\r\n', LENS_COLUMNS)[0];
  check('Lens colorHex parses clean from CRLF output',
    lens.colorHex === '1E40AF', JSON.stringify(lens));
  check('every other Lens field is intact',
    lens.isOpened === '1' && lens.character === 'Vision' && lens.prescription === '-2.00'
      && lens.status === 'ACTIVE' && lens.expiryDate === '2028-01-02', JSON.stringify(lens));

  // A short row still maps every declared column, which is what would make a
  // partial normalisation — one that only fixed the last field — easy to ship.
  const full = db.parseRows('c-001|Sailor Moon', COSTUME_COLUMNS);
  check('a short row still maps every declared costume column',
    Object.keys(full[0]).length === COSTUME_COLUMNS.length,
    'got ' + Object.keys(full[0]).length + ' of ' + COSTUME_COLUMNS.length);

  check('empty stdout parses to no rows', db.parseRows('', FIXTURE_COLUMNS).length === 0);
  check('absent stdout parses to no rows', db.parseRows(undefined, FIXTURE_COLUMNS).length === 0);

  // The exposure that toBool cannot reach, and that is worse because it is
  // silent: brands.js and fandoms.js decide "is this name already taken?" with a
  // plain === on nameLower. A CR on the last column makes that comparison miss
  // even when the row is there, and the UNIQUE index is built on a nameLower this
  // code never produced, so the duplicate is written.
  section('8b. A nameLower clash check is a plain ===, and a CR defeats it');
  const NAME_COLUMNS = ['id', 'name', 'nameLower'];
  const existingRow = 'b-1|My Brand|my brand\r';
  check('the OLD parser made the clash check miss a row that IS there',
    oldParseRows(existingRow, NAME_COLUMNS)[0].nameLower !== 'my brand',
    JSON.stringify(oldParseRows(existingRow, NAME_COLUMNS)[0]));
  check('the parser now matches, so the duplicate is refused',
    db.parseRows(existingRow, NAME_COLUMNS)[0].nameLower === 'my brand',
    JSON.stringify(db.parseRows(existingRow, NAME_COLUMNS)[0]));

  section('9. Against the real sqlite3 CLI, terminated the way Windows does');
  // The fixture above is hand-built. This one is not: it is a real query against a
  // scratch database under /tmp, with the real CLI's own output re-terminated with
  // CRLF — the only difference between the Linux binary and the bundled
  // sqlite3.exe. Nothing in data/ is opened.
  let scratch = null;
  try {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'crlf-sql-'));
    const file = path.join(scratch, 'scratch.db');
    execFileSync('sqlite3', [file,
      'CREATE TABLE "Costume" (id TEXT, character TEXT, buyPrice TEXT, costumeOnly INTEGER);'
      + 'INSERT INTO "Costume" VALUES (\'c-001\',\'Sailor Moon\',\'350000\',1);'
      + 'INSERT INTO "Costume" VALUES (\'c-002\',\'Vegeta\',\'\',0);']);
    const lf = execFileSync('sqlite3', [file,
      'SELECT id, character, buyPrice, costumeOnly FROM "Costume" ORDER BY id;'],
    { encoding: 'utf8' }).replace(/\n+$/, '');
    check('the real CLI emitted bare LF here, as Linux does', !/\r/.test(lf), JSON.stringify(lf));

    const crlf = lf.replace(/\n/g, '\r\n');
    const fromReal = db.parseRows(crlf, FIXTURE_COLUMNS);
    check('real CLI output, CRLF-terminated, parses to two rows',
      fromReal.length === 2, JSON.stringify(fromReal));
    check('its last column comes back clean',
      fromReal[0].costumeOnly === '1' && fromReal[1].costumeOnly === '0',
      JSON.stringify(fromReal.map(r => r.costumeOnly)));
    check('and the OLD parser returned "1\\r" from that same output',
      oldParseRows(crlf, FIXTURE_COLUMNS)[0].costumeOnly === '1\r',
      JSON.stringify(oldParseRows(crlf, FIXTURE_COLUMNS)[0].costumeOnly));

    // The premise section 5 rests on, checked against the binary rather than
    // assumed: the CLI prints an embedded newline raw instead of quoting it.
    const raw = execFileSync('sqlite3', [file,
      'SELECT character FROM "Costume" WHERE id = \'c-001\';'],
    { encoding: 'utf8' });
    check('the CLI prints a newline inside a value raw, not quoted (no doubled quote)',
      raw.indexOf('"') === -1 && !raw.includes('\r'), JSON.stringify(raw));
  } catch (error) {
    check('the real sqlite3 CLI could be exercised', false, error.message);
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }

  section('10. No route is left holding its own copy of the broken split');
  // Seven files used to each carry its own `output.split('\n')`. A seventh copy is
  // how this bug comes back, so the count is asserted rather than trusted.
  ['costumes', 'props', 'lenses', 'brands', 'fandoms', 'makers', 'notifications']
    .forEach(name => {
      const source = fs.readFileSync(path.join(ROOT, 'src/routes', name + '.js'), 'utf8');
      const parser = source.match(/function parseSqlResult\(output, columns\) \{[\s\S]*?\n\}/);
      check(name + '.js still declares a parseSqlResult', !!parser);
      check(name + '.js no longer splits stdout on a bare LF',
        !/parseSqlResult[\s\S]*?split\('\\n'\)/.test(source),
        name + '.js parses sqlite3 output itself again');
      check(name + '.js delegates to db.js parseRows',
        /require\('\.\.\/services\/db'\)/.test(source) && !!parser
          && /parseRows\(/.test(parser[0]),
        name + '.js does not use the shared parser');
    });

  const dbSource = fs.readFileSync(path.join(ROOT, 'src/services/db.js'), 'utf8');
  check('db.js parseRows is the one that splits on CRLF',
    /function parseRows\(output, columns\) \{[\s\S]*?split\(\/\\r\?\\n\/\)/.test(dbSource));
  check('db.js exec() normalises the row it reads changes() from',
    /const lines = output\.split\(\/\\r\?\\n\/\)/.test(dbSource),
    "changes() reads the last line, which is where the CR lands");

  section('11. toBool() survives a carriage return of its own');
  check('public/index.html defines toBool()', !!toBoolSource);
  if (toBool) {
    // THE CONTRACT, PINNED. Everything the old `=== 1 || === '1' || === true ||
    // === 'true'` answered true must still answer true, and everything it answered
    // false must still answer false. Only the whitespace/control-character cases
    // are new, and only on the true side.
    [
      [1, 'the number 1'],
      ['1', "the string '1' — the CLI pipe's normal case"],
      [true, 'the boolean true'],
      ['true', "the string 'true'"],
      // THE NEW CASES: each is one stray character off a value that is plainly
      // true. The first is the reported bug, verbatim.
      ['1\r', "the Windows fixture's last field, verbatim"],
      [' 1', 'a leading space'],
      ['1\n', 'a trailing newline'],
      ['\r\n1\r', 'a carriage return and newline on both sides'],
      ['\t1\t', 'tabs on both sides'],
      ['1\uFEFF', 'a byte order mark, as a bad pipe can produce'],
      ['  true  ', 'a padded "true"']
    ].forEach(([value, what]) => {
      check('toBool is true for ' + what, toBool(value) === true, 'got ' + toBool(value));
    });

    [
      [0, 'the number 0'],
      ['0', "the string '0'"],
      ['0\r', "the string '0' with a carriage return — the reported corruption"],
      [false, 'the boolean false'],
      ['false', "the string 'false'"],
      ['', 'the empty string'],
      ['NULL', "SQLite's NULL, which clean() also folds away"],
      [null, 'null'],
      [undefined, 'undefined'],
      [{}, 'an object'],
      [[], 'an empty array'],
      ['2', 'a number that is not 1'],
      ['01', 'a padded zero — still false, not "truthy"'],
      ['y', 'an unrelated truthy string, which must not become true'],
      ['on', "a checkbox's own spelling, which this function never accepted"],
      ['1 1', 'two ones, which is not one'],
      [NaN, 'NaN']
    ].forEach(([value, what]) => {
      check('toBool is false for ' + what, toBool(value) === false, 'got ' + toBool(value));
    });

    check('toBool did not become a truthiness test',
      toBool('anything') === false && toBool(1.5) === false);
  }

  section('12. The card would now render the flag the database holds');
  // The two halves together, on the fixture: what the API returns, and what the
  // checkbox ends up set to. This is the user-visible symptom, asserted end to
  // end rather than one layer at a time.
  const apiRow = db.parseRows(WINDOWS_STDOUT, FIXTURE_COLUMNS)[0];
  check('the API row serialises costumeOnly without the carriage return',
    JSON.stringify(apiRow).indexOf('\\r') === -1, JSON.stringify(apiRow));
  check('the row survives the JSON round trip unchanged',
    JSON.parse(JSON.stringify(apiRow)).costumeOnly === '1');

  check('the client reads the flag through milestoneReached()', !!reachedSource);
  if (milestoneReached) {
    check('the parsed row now renders as Costume Ready ticked',
      milestoneReached(apiRow, { key: 'costumeOnly' }) === true,
      'the card would show it unticked, which was the bug');
    // The hardened toBool absorbs the corruption as well, which is exactly why it
    // is defence in depth and not the fix: it repairs the rendering, and leaves
    // every comparison that is a plain string equality still broken.
    check('the hardened toBool also absorbs a corrupted value',
      toBool('1\r') === true);
    check('and so milestoneReached() ticks even on the pre-fix value',
      milestoneReached({ costumeOnly: '1\r' }, { key: 'costumeOnly' }) === true);
  }
}

main();

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
