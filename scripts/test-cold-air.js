const assert = require('assert');
const {
  buildState, findGateQualify, gateReading, cityReading, findCityQualify,
  RULE_VERSION, GATE_RULES, CITY_DROP_RULES, CFG,
} = require('../cold-air-engine');

const HOUR = 3600e3;
const start = Date.parse('2026-11-01T00:00:00+08:00');
const key = (h) => new Date(start + (h + 8) * HOUR).toISOString().slice(0, 16);
const GATES = ['440200', '441800', '441600', '441400'];

function makeSeries(temps, dirs, spds, rainFn, firstHour = 0) {
  return temps.map((temp, i) => ({
    t: key(firstHour + i),
    temp,
    dir: dirs[i],
    spd: spds[i],
    rain: rainFn ? rainFn(i) : 0,
  }));
}

const flat = (n, v) => Array.from({ length: n }, () => v);
const ramp = (n, from, to) => Array.from({ length: n }, (_, i) => Math.round((from + ((to - from) * i) / (n - 1)) * 10) / 10);

/* ---------------- 关口：任意两站达标即开启过程（口径未变） ---------------- */

function gatePair(drop = 6, spd = 1.6, dir = 350, at = 24, gap = 24) {
  return [
    { t: key(at - gap), temp: 20, dir: 180, spd: 3, rain: 0 },
    { t: key(at), temp: 20 - drop, dir, spd, rain: 0 },
  ];
}

for (const [label, drop, spd, dir, passed, channel] of [
  ['6C + level 2 equality', 6, 1.6, 350, true, 'drop6'],
  ['3C + level 3 equality', 3, 3.4, 350, true, 'drop3'],
  ['qualified drop is rounded for display', 6.14, 1.6, 350, true, 'drop6'],
  ['3C + stronger wind', 3, 5.5, 350, true, 'drop3'],
  ['6C + level 4 wind', 6, 5.5, 350, true, 'drop6'],
  ['5.9C + level 2', 5.9, 1.6, 350, false, ''],
  ['5.99C + level 2', 5.99, 1.6, 350, false, ''],
  ['2.9C + level 3', 2.9, 3.4, 350, false, ''],
  ['2.99C + level 3', 2.99, 3.4, 350, false, ''],
  ['3C + level 2', 3, 1.6, 350, false, ''],
  ['3C just below level 3', 3, 3.39, 350, false, ''],
  ['6C just below level 2', 6, 1.59, 350, false, ''],
  ['southerly wind', 6, 3.4, 180, false, ''],
  ['north at 0 degrees', 6, 1.6, 0, true, 'drop6'],
  ['northeast boundary', 6, 1.6, 67.5, true, 'drop6'],
  ['outside northeast boundary', 6, 1.6, 67.51, false, ''],
  ['northwest boundary', 6, 1.6, 292.5, true, 'drop6'],
  ['outside northwest boundary', 6, 1.6, 292.49, false, ''],
  ['north at 360 degrees', 6, 1.6, 360, true, 'drop6'],
]) {
  const series = gatePair(drop, spd, dir);
  const reading = gateReading(series, 1);
  assert.strictEqual(reading.passed, passed, label);
  assert.strictEqual(reading.drop, Math.round(drop * 10) / 10, `${label}: display rounding`);
  assert.strictEqual(Boolean(findGateQualify(series, '')), passed, `${label}: qualification`);
  if (passed) assert.strictEqual(cityReading(series, 1).channel, channel, `${label}: city drop channel (same values as gates for now)`);
}

assert.deepStrictEqual(gateReading(gatePair(), 1), { drop: 6, north: true, level: 2, passed: true });
assert.deepStrictEqual(gateReading(gatePair(3, 3.4), 1), { drop: 3, north: true, level: 3, passed: true });

for (const [label, index, field, output, expected] of [
  ['current temperature', 1, 'temp', 'drop', null],
  ['baseline temperature', 0, 'temp', 'drop', null],
  ['wind speed', 1, 'spd', 'level', null],
  ['wind direction', 1, 'dir', 'north', false],
]) {
  for (const missing of [null, undefined, NaN]) {
    const series = gatePair();
    series[index][field] = missing;
    const reading = gateReading(series, 1);
    assert.strictEqual(reading[output], expected, `missing ${label}: ${String(missing)}`);
    assert.strictEqual(reading.passed, false, `missing ${label} cannot pass`);
    assert.strictEqual(findGateQualify(series, ''), null, `missing ${label} cannot qualify`);
  }
}
for (const gap of [23, 25]) {
  const series = gatePair(6, 1.6, 350, 24, gap);
  assert.strictEqual(gateReading(series, 1).drop, null, `${gap}h is not a 24h baseline`);
  assert.strictEqual(gateReading(series, 1).passed, false);
  assert.strictEqual(findGateQualify(series, ''), null);
}

for (const [label, change, startHour] of [
  ['missing temperature, warming and swinging wind', () => {}, 21],
  ['missing intermediate hour', (s) => s.splice(2, 1), 23],
  ['intermediate southerly wind', (s) => { s[3].dir = 180; }, 24],
  ['intermediate weak wind', (s) => { s[3].spd = 1.59; }, 24],
  ['intermediate missing wind', (s) => { s[3].spd = null; }, 24],
]) {
  const series = [gatePair()[0], ...makeSeries([17, null, 21, 14], [292.5, 67.5, 0, 350], flat(4, 1.6), undefined, 21)];
  change(series);
  assert.strictEqual(gateReading(series, series.length - 1).passed, true, label);
  const hit = findGateQualify(series, '');
  assert.ok(hit, label);
  assert.strictEqual(hit.at, key(24), label);
  assert.strictEqual(hit.sAt, key(startHour), `${label}: sAt only tracks consecutive hourly north wind`);
  assert.strictEqual(hit.drop, 6, label);
}
const repeated = [gatePair()[0], gatePair(6, 1.6, 350, 25)[0], gatePair()[1], gatePair(6, 1.6, 350, 25)[1]];
assert.strictEqual(findGateQualify(repeated, key(23)).at, key(24), 'first qualification after minAt');
assert.strictEqual(findGateQualify(repeated, key(24)).at, key(25), 'minAt is exclusive');
assert.strictEqual(findGateQualify(repeated, key(24)).sAt, key(24), 'sAt can precede minAt qualification');
assert.strictEqual(findGateQualify(repeated, key(25)), null);

/* ---------------- 城市：三通道任一成立即转蓝 ---------------- */

// 城市判定的最小样本：0 时为 24h 前的基准，24 时为当前整点
function cityPair({ base = 20, now = base, dir = 350, spd = 3.4, baseDir = 180 } = {}) {
  return [
    { t: key(0), temp: base, dir: baseDir, spd: 3, rain: 0 },
    { t: key(24), temp: now, dir, spd, rain: 0 },
  ];
}

// 通道②「24h 降温 ≥6℃ + 北风 ≥2 级」与通道③「≥3℃ + ≥3 级」的边界
for (const [label, now, spd, ok, channel] of [
  ['6.0C + level 2', 14, 1.6, true, 'drop6'],
  ['6.14C + level 2 rounds down to 6.1', 13.86, 1.6, true, 'drop6'],
  ['5.9C + level 2', 14.1, 1.6, false, ''],
  ['3.0C + level 3', 17, 3.4, true, 'drop3'],
  ['2.9C + level 3', 17.1, 3.4, false, ''],
  ['3.0C + level 2 is not enough', 17, 1.6, false, ''],
  ['6.0C + level 4 also counts as drop6', 14, 5.5, true, 'drop6'],
  ['southerly wind never qualifies', 14, 3.4, false, ''],
]) {
  const dir = label.startsWith('southerly') ? 180 : 350;
  const series = cityPair({ now, dir, spd });
  const reading = cityReading(series, 1);
  assert.strictEqual(reading.ok, ok, label);
  assert.strictEqual(reading.channel, channel, `${label}: channel`);
  assert.strictEqual(Boolean(findCityQualify(series, '')), ok, `${label}: qualification`);
  if (ok) {
    const hit = findCityQualify(series, '');
    assert.strictEqual(hit.at, key(24), label);
    assert.strictEqual(hit.channel, channel, `${label}: hit channel`);
    assert.strictEqual(hit.drop, Math.round((20 - now) * 10) / 10, `${label}: 24h drop`);
  }
}

// 通道①「非北风一次性转北，≥3 级并维持 ≥2 小时」——与降温无关
const shiftSeries = (dirs = [180, 350, 340], spds = [3, 3.4, 3.4]) =>
  makeSeries(flat(3, 20), dirs, spds, undefined, 0);

let series = shiftSeries();
let reading = cityReading(series, 1);
assert.strictEqual(reading.drop, null, 'no 24h baseline → drop is null');
assert.strictEqual(reading.shift, true, 'non-north → north with level 3 for 2h qualifies');
assert.strictEqual(reading.channel, 'shift');
let hit = findCityQualify(series, '');
assert.strictEqual(hit.at, key(1), 'arrival time is the shift hour itself');
assert.strictEqual(hit.channel, 'shift');
assert.strictEqual(hit.level, 3);
assert.strictEqual(hit.kind, '干冷南下');

for (const [label, build] of [
  ['already north one hour earlier', () => shiftSeries([350, 350, 340])],
  ['only one qualifying hour', () => shiftSeries([180, 350], [3, 3.4])],
  ['second hour drops to level 2', () => shiftSeries([180, 350, 340], [3, 3.4, 3.39])],
  ['second hour swings back south', () => shiftSeries([180, 350, 180], [3, 3.4, 3.4])],
  ['second hour missing', () => makeSeries(flat(2, 20), [180, 350], [3, 3.4], undefined, 0)],
  ['previous hour missing direction', () => {
    const s = shiftSeries([null, 350, 340]);
    s[0].dir = null;
    return s;
  }],
  ['two hour gap before the shift', () => [
    { t: key(-2), temp: 20, dir: 180, spd: 3, rain: 0 },
    ...makeSeries(flat(2, 20), [350, 340], [3.4, 3.4], undefined, 0),
  ]],
  ['level 2 wind at the shift hour', () => shiftSeries([180, 350, 340], [3, 3.39, 3.4])],
  ['wind speed missing at the shift hour', () => shiftSeries([180, 350, 340], [3, null, 3.4])],
]) {
  series = build();
  assert.strictEqual(cityReading(series, 1).shift, false, label);
  assert.strictEqual(findCityQualify(series, ''), null, `${label}: cannot qualify`);
}
// 225° 是西南风（非北风），转到北风同样属于“一次性转北”
series = shiftSeries([225, 350, 340]);
assert.strictEqual(cityReading(series, 1).shift, true, 'southwest → north counts as a shift');
assert.strictEqual(findCityQualify(series, '').channel, 'shift');

// 最小样本只有 2 个小时：24h 降温可以判定，但转北无法验证“维持 2 小时”
series = cityPair({ now: 14, spd: 4 });
assert.strictEqual(cityReading(series, 1).shift, false, 'a single hour cannot prove a 2h shift');
assert.strictEqual(cityReading(series, 1).channel, 'drop6', 'the drop channel still works');

// minAt 独占：同一段里可以连续有多个达标整点
const twoHits = makeSeries(
  [...flat(24, 20), ...flat(4, 14)],
  [...flat(24, 180), 350, 350, 350, 350],
  [...flat(24, 3), ...flat(4, 3.4)],
  undefined, -24
);
assert.strictEqual(findCityQualify(twoHits, '').at, key(0), 'first qualifying hour');
assert.strictEqual(findCityQualify(twoHits, key(0)).at, key(1), 'minAt is exclusive for cities too');
assert.strictEqual(findCityQualify(twoHits, key(3)), null);

/* ---------------- 整体流程 ---------------- */

function build(gzFrom = 3, hours = 24) {
  const series = {};
  // 关口：24h 降温 4.2℃ + 北风 4 级 → 走「≥3℃ + ≥3级」，首站在 4 时达标
  const gateTemps = [20, 19.6, 18.2, 17.1, 15.8, ...flat(hours - 5, 15.5)].slice(0, hours);
  for (const ad of GATES) {
    series[ad] = makeSeries(gateTemps, [190, ...flat(hours - 1, 350)], [3, ...flat(hours - 1, 4)]);
  }
  // 广州：转北前 30℃、转北后 23℃（24h 降温 7℃）+ 降水 → 通道②，锋面型
  const gzTemps = [...flat(gzFrom, 30), ...flat(hours - gzFrom, 23)];
  const gzDirs = [...flat(gzFrom, 180), ...flat(hours - gzFrom, 340)];
  series['440100'] = makeSeries(gzTemps, gzDirs, flat(hours, 3), (i) => (i === gzFrom ? 1.2 : 0));
  // 其余城市：不转北、降温不足 → 待抵达
  for (const ad of ['440300', '440600', '440500']) {
    series[ad] = makeSeries(ramp(hours, 26, 24), flat(hours, 170), flat(hours, 3));
  }
  // 统一补 24h 前史（首小时值沿平，风向偏南）
  for (const ad of Object.keys(series)) {
    series[ad] = [...makeSeries(flat(24, series[ad][0].temp), flat(24, 180), flat(24, 3), undefined, -24), ...series[ad]];
  }
  return series;
}

const initial = buildState(build(3, 7), {});
let state = initial;
assert.strictEqual(RULE_VERSION, 4);
assert.strictEqual(state.ruleVersion, RULE_VERSION);
assert.strictEqual(state.event.status, 'active', 'event should open');
assert.strictEqual(state.event.openedAt, key(4));
assert.strictEqual(state.event.windowStart, key(1));
assert.strictEqual(state.stats.gatePassed, 4);
assert.strictEqual(state.cities['440200'].status, 'arrived', 'gate city itself should be blue');
assert.strictEqual(state.cities['440100'].status, 'arrived', 'guangzhou should turn blue');
assert.strictEqual(state.cities['440100'].at, key(3), 'first hour that satisfies a channel');
assert.strictEqual(state.cities['440100'].channel, 'drop6', '24h drop channel drives guangzhou');
assert.strictEqual(state.cities['440100'].drop, 7);
assert.strictEqual(state.cities['440100'].kind, '锋面型南下');
assert.strictEqual(state.cities['440300'].status, 'pending');
assert.strictEqual(state.event.closesAt, key(28), 'closes 24h after the last arrival (gate cities arrive at 4)');

const warm = Object.fromEntries(Object.keys(build()).map((ad) => [ad, makeSeries(flat(21, 26), flat(21, 170), flat(21, 3), undefined, 7)]));
state = buildState(warm, state);
assert.strictEqual(state.event.status, 'active', 'still active one hour before 24h close');
assert.strictEqual(state.cities['440100'].status, 'arrived', 'warming and south wind do not clear an arrival');
assert.strictEqual(state.cities['440100'].at, key(3));
assert.strictEqual(state.stats.gatePassed, 4, 'gate history survives absent qualifying samples');
assert.deepStrictEqual(state.gate, initial.gate);

function warmAfterArrival(series) {
  for (const points of Object.values(series)) {
    for (const point of points) {
      if (point.t >= key(7)) Object.assign(point, { temp: 26, dir: 170, spd: 3, rain: 0 });
    }
  }
  return series;
}
const late = warmAfterArrival(build(3, 31));
state = buildState(late, state);
assert.strictEqual(state.event.status, 'watching', 'event closes exactly 24h after the last arrival');
assert.strictEqual(state.cities['440100'].status, 'pending', 'blue cleared on close');
assert.strictEqual(state.stats.arrived, 0);
assert.strictEqual(state.closedAt, key(28));
assert.strictEqual(state.stats.gatePassed, 0, 'gate markers reset on the close frame');
for (const ad of GATES) assert.strictEqual(state.gate[ad].passed, false);
state = buildState(late, state);
assert.strictEqual(state.event.status, 'watching', 'no immediate reopen from stale gate data');
assert.strictEqual(state.closedAt, key(28));
assert.strictEqual(state.stats.gatePassed, 0, 'old qualifications cannot restore closed gate markers');

const surge = warmAfterArrival(build(3, 40));
for (const ad of GATES) {
  const temps = [25, 23.1, 23.1, 21];
  for (let h = 32; h < 36; h++) Object.assign(surge[ad].find((p) => p.t === key(h)), { temp: temps[h - 32], dir: 350, spd: 4 });
  assert.strictEqual(findGateQualify(surge[ad], '').at, key(4), 'old gate records remain in the series');
  assert.strictEqual(findGateQualify(surge[ad], state.closedAt).at, key(35), 'new qualification must be after close');
}
for (let h = 36; h < 40; h++) Object.assign(surge['440100'].find((p) => p.t === key(h)), { temp: 24 - (h - 36), dir: 350, spd: 4 });
state = buildState(surge, state);
assert.strictEqual(state.event.status, 'active', 'new surge should reopen the event');
assert.strictEqual(state.event.openedAt, key(35));
assert.strictEqual(state.cities['440200'].status, 'arrived', 'gate city arrives in new event');
assert.strictEqual(state.cities['440200'].at, key(35));
assert.strictEqual(state.cities['440100'].status, 'arrived', 'guangzhou arrives in new event');
assert.strictEqual(state.cities['440100'].at, key(36), 'the wind shift alone lights the city up before the 24h drop matures');
assert.strictEqual(state.cities['440100'].channel, 'shift');
assert.strictEqual(state.event.closesAt, key(60));

const gateSnapshot = (times) => Object.fromEntries(GATES.map((ad, i) => [ad, gatePair(6, 1.6, 350, times[i])]));
// 规则：任意两站达标即开启过程，单站达标仍只是待抵达
const one = gateSnapshot([24, 24, 24, 24]);
for (const ad of GATES.slice(1)) one[ad][1].temp = 20;
const lone = buildState(one, {});
assert.strictEqual(lone.event.status, 'watching', 'a single qualifying gate cannot open an event');
assert.strictEqual(lone.stats.gatePassed, 1);

const twoGates = gateSnapshot([24, 25, 24, 24]);
for (const ad of GATES.slice(2)) twoGates[ad][1].temp = 20;
const pair = buildState(twoGates, {});
assert.strictEqual(pair.event.status, 'active', 'two qualifying gates open the event');
assert.strictEqual(pair.stats.gatePassed, 2);
assert.strictEqual(pair.event.openedAt, key(25), 'second gate opens the event');

// 两站开启过程后，城市仍按各自的达标时刻逐渐转蓝
const pairSeries = build(3, 7);
for (const ad of ['441600', '441400']) {
  for (const point of pairSeries[ad]) Object.assign(point, { temp: pairSeries[ad][0].temp, dir: 170 });
}
const pairCity = buildState(pairSeries, {});
assert.strictEqual(pairCity.event.status, 'active', 'two gates plus a cooling city open the event');
assert.strictEqual(pairCity.stats.gatePassed, 2);
assert.strictEqual(pairCity.cities['440100'].status, 'arrived', 'city turns blue on its own timing');
assert.strictEqual(pairCity.cities['440100'].at, key(3));
assert.strictEqual(pairCity.cities['440300'].status, 'pending', 'cities without a drop stay pending');

for (const [times, status] of [
  [[24, 25, 26, 27], 'active'],
  [[0, 40, 80, 120], 'watching'],
]) {
  const snapshot = buildState(gateSnapshot(times), {});
  assert.strictEqual(snapshot.stats.gatePassed, 4);
  assert.strictEqual(snapshot.event.status, status, `gate span ${times.join('/')}`);
  for (const [i, ad] of GATES.entries()) assert.strictEqual(snapshot.gate[ad].at, key(times[i]));
  if (status === 'active') assert.strictEqual(snapshot.event.openedAt, key(times[1]), 'the earliest qualifying pair opens the event');
}

for (const version of [undefined, 1, 3]) {
  const legacy = { ...initial, ruleVersion: version, closedAt: key(100), event: { ...initial.event, openedAt: key(-10) } };
  const cleared = buildState({}, legacy);
  assert.strictEqual(cleared.ruleVersion, RULE_VERSION);
  assert.strictEqual(cleared.event.status, 'watching', 'legacy event must not survive without current qualifications');
  assert.strictEqual(cleared.closedAt, '', 'legacy closedAt must not block recalculation');
  assert.strictEqual(cleared.stats.arrived, 0);
  assert.strictEqual(cleared.stats.gatePassed, 0);
  const recalculated = buildState(build(3, 7), legacy);
  assert.strictEqual(recalculated.event.status, 'active');
  assert.strictEqual(recalculated.event.openedAt, key(4), 'legacy opening time is recomputed');
  assert.strictEqual(recalculated.closedAt, '');
  assert.strictEqual(recalculated.event.closesAt, key(28));
}

assert.deepStrictEqual(CFG.gateRules, [{ drop: 6, level: 2 }, { drop: 3, level: 3 }], '关口门槛保持原样');
assert.deepStrictEqual(CFG.cityDropRules, [{ drop: 6, level: 2 }, { drop: 3, level: 3 }], '城市降温通道');
assert.deepStrictEqual(GATE_RULES, CFG.gateRules);
assert.deepStrictEqual(CITY_DROP_RULES, CFG.cityDropRules);
assert.strictEqual(CFG.cityShiftLevel, 3);
assert.strictEqual(CFG.cityShiftHours, 2);

// 两份门槛互相独立：改城市表不允许影响关口判定
CFG.cityDropRules[0].drop = 99;
assert.strictEqual(gateReading(gatePair(6, 1.6, 350), 1).passed, true, 'gate still passes on its own two rules');
assert.strictEqual(cityReading(gatePair(6, 1.6, 350), 1).ok, false, 'city 2-level wind no longer qualifies under the mutated table');
CFG.cityDropRules[0].drop = 6;
assert.strictEqual(cityReading(gatePair(6, 1.6, 350), 1).channel, 'drop6');

console.log('cold-air engine tests passed');
