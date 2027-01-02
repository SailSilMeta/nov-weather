const { writeJsonAtomic } = require('./fetch-typhoons');

const SOURCE = '广东省气象局';
const BASE = 'https://wxc.gd121.cn/gdecloud/servlet/servletcityweatherall4';
// 省台"预警信号实时分布图"的真正数据源：与 gd121 首页地图同源（含镇街级明细）
const MAP_SIGNAL_URL = 'https://www.gd121.cn/api/yj.json';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';
const CITY_BY_CODE = new Map();
const CITIES = [
  [440100, '广州市'], [440200, '韶关市'], [440300, '深圳市'], [440400, '珠海市'], [440500, '汕头市'],
  [440600, '佛山市'], [440700, '江门市'], [440800, '湛江市'], [440900, '茂名市'], [441200, '肇庆市'],
  [441300, '惠州市'], [441400, '梅州市'], [441500, '汕尾市'], [441600, '河源市'], [441700, '阳江市'],
  [441800, '清远市'], [441900, '东莞市'], [442000, '中山市'], [445100, '潮州市'], [445200, '揭阳市'],
  [445300, '云浮市'],
];

// 与前端 TYPE_DEFS 的 aliases 对齐：同区县同类型只保留最新一条（地图接口有缓存延迟，地市接口更新）
const SIGNAL_TYPE_ALIASES = [
  ['森林草原火险', 'fire'], ['森林火险', 'fire'], ['草原火险', 'fire'], ['火险', 'fire'],
  ['海上雷雨大风', 'wind'], ['雷雨大风', 'wind'], ['海上大风', 'wind'], ['大风', 'wind'],
  ['强季风', 'monsoon'], ['台风', 'typhoon'], ['暴雨', 'rain'], ['寒潮', 'cold'], ['寒冷', 'cold'],
  ['高温', 'heat'], ['干旱', 'drought'], ['雷电', 'lightning'], ['冰雹', 'hail'],
  ['霜冻', 'frost'], ['大雾', 'fog'], ['灰霾', 'haze'], ['霾', 'haze'],
  ['道路结冰', 'ice'], ['道路冰雪', 'ice'],
];
function signalTypeKey(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  const hit = SIGNAL_TYPE_ALIASES.find(([alias]) => raw.includes(alias));
  return hit ? hit[1] : raw;
}

async function fetchCity(code) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(`${BASE}?DISTRICTCODE=${code}&FROM=binfen`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Referer: 'https://wxc.gd121.cn/', Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    return (Array.isArray(json.rows) ? json.rows : []).flatMap((row) => (Array.isArray(row.yjrows) ? row.yjrows : []));
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMapSignals() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(MAP_SIGNAL_URL, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Referer: 'https://www.gd121.cn/index.shtml', Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    return Array.isArray(json.DATA) ? json.DATA : [];
  } finally {
    clearTimeout(timer);
  }
}

// 地图接口按镇街（9 位码）重复下发同一信号：统一收敛到 6 位区县码（中山/东莞等直筒子市即市码）
function signalsFromMapRows(rows) {
  CITIES.forEach(([code, name]) => CITY_BY_CODE.set(String(code), name));
  const nameByCode = new Map();
  for (const row of rows) {
    const code = String((row && row.AREACODE) || '').trim();
    if (/^44\d{4}$/.test(code) && row.SUBAREANAME) nameByCode.set(code, String(row.SUBAREANAME).trim());
  }
  const map = new Map();
  for (const row of rows) {
    if (!row || String(row.SEVERITY) === '6') continue;
    const title = String(row.TITLE || '').trim();
    if (!title) continue;
    const severity = String(row.SEVERITY_CNNAME || '').trim();
    const publishdate = String(row.PUBLISHDATE || '').trim();
    const id = String(row.INDENTIFIER || '').trim();
    for (const raw of String(row.AREACODE || '').split(',')) {
      const trimmed = raw.trim();
      const code = trimmed.slice(0, 6);
      if (!/^44\d{4}$/.test(code) || code === '440000') continue;
      const city = CITY_BY_CODE.get(code) || CITY_BY_CODE.get(`${code.slice(0, 4)}00`) || '';
      const district = trimmed.length === 6
        ? (String(row.SUBAREANAME || '').trim() || nameByCode.get(code) || city)
        : (nameByCode.get(code) || city);
      const category = String(row.CATEGORY_CNNAME || '').trim();
      const item = {
        id: id ? `gd-${id}` : '',
        city,
        district,
        adcode: code,
        level: severity,
        title,
        category,
        typeKey: signalTypeKey(`${category} ${title}`),
        publishdate,
      };
      const key = `${code}|${title}`;
      const prev = map.get(key);
      if (!prev || publishdate > prev.publishdate) map.set(key, item);
    }
  }
  return [...map.values()];
}

// 省台信号（全类型）：用于区县着色与"省台下架联动"，不进预警列表
function signalOf(row, cityName) {
  if (!row || typeof row !== 'object') return null;
  const title = String(row.yjtitle || '').trim();
  if (!title) return null;
  const id = String(row.indentifier || row.identifier || '').trim();
  const district = String(row.SUBAREANAME || '').trim() || cityName;
  const category = String(row.category_cnname || '').trim();
  return {
    id: id ? `gd-${id}` : '',
    city: cityName,
    district,
    adcode: String(row.areacode || '').trim(),
    level: String(row.yjseverity_cnname || '').trim(),
    title,
    category,
    typeKey: signalTypeKey(`${category} ${title}`),
    publishdate: String(row.publishdate || '').trim(),
  };
}

// 合并两套省台信号：地图接口（yj.json）保留镇街收敛后的区县精度，地市接口补全地图缺失/滞后的地市
function mergeSignalList(mapSignals, citySignals) {
  const merged = new Map();
  for (const item of [...(mapSignals || []), ...(citySignals || [])]) {
    if (!item || !/^44\d{4}$/.test(String(item.adcode || ''))) continue;
    const typeKey = item.typeKey || signalTypeKey(`${item.category || ''} ${item.title || ''}`);
    const key = `${item.adcode}|${typeKey}`;
    const prev = merged.get(key);
    if (!prev || String(item.publishdate || '') > String(prev.publishdate || '')) merged.set(key, item);
  }
  return [...merged.values()];
}

function normalize(row, cityName) {
  if (!row || typeof row !== 'object') return null;
  const title = String(row.yjtitle || '').trim();
  const category = String(row.category_cnname || '');
  if (!title || (!category.includes('森林火险') && !title.includes('森林火险') && !title.includes('火险'))) return null;
  const id = String(row.indentifier || row.identifier || '').trim();
  if (!id) return null;
  const district = String(row.SUBAREANAME || '').trim();
  const place = district && district !== cityName ? `${cityName} · ${district}` : cityName;
  return {
    id: `gd-${id}`,
    title,
    place,
    province: '广东省',
    city: cityName,
    district,
    level: String(row.yjseverity_cnname || '').trim(),
    publishdate: String(row.publishdate || '').trim(),
    content: String(row.content || '').trim(),
    sender: String(row.sender_cnname || '').trim(),
    url: String(row.yjurl || 'https://www.gd121.cn/').trim(),
    icon: String(row.yjicon || '').trim(),
  };
}

async function fetchGdFire() {
  const alerts = [];
  const signals = [];
  let cursor = 0;
  let ok = 0;
  const mapTask = fetchMapSignals().then(signalsFromMapRows).catch(() => null);
  async function worker() {
    while (cursor < CITIES.length) {
      const [code, cityName] = CITIES[cursor++];
      try {
        const rows = await fetchCity(code);
        ok++;
        for (const row of rows) {
          const item = normalize(row, cityName);
          if (item) alerts.push(item);
          const signal = signalOf(row, cityName);
          if (signal && signal.district && /^44\d{4}$/.test(signal.adcode)) signals.push(signal);
        }
      } catch (e) {
        /* A failed city leaves the other cities usable. */
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  if (!ok) throw new Error('广东森林火险接口不可用');
  const unique = new Map();
  for (const item of alerts) {
    const prev = unique.get(item.id);
    if (!prev || String(item.publishdate) > String(prev.publishdate)) unique.set(item.id, item);
  }
  const list = [...unique.values()].sort((a, b) => String(b.publishdate).localeCompare(String(a.publishdate)));
  const signalMap = new Map();
  for (const item of signals) {
    const key = `${item.city}|${item.district}|${item.title}`;
    const prev = signalMap.get(key);
    if (!prev || item.publishdate > prev.publishdate) signalMap.set(key, item);
  }
  const mapSignals = await mapTask;
  const citySignals = [...signalMap.values()];
  const signalList = mergeSignalList(mapSignals, citySignals)
    .sort((a, b) => String(b.publishdate).localeCompare(String(a.publishdate)));
  const hasMap = Boolean(mapSignals && mapSignals.length);
  return {
    source: SOURCE,
    fetchedAt: new Date().toISOString(),
    citiesOk: ok,
    citiesTotal: CITIES.length,
    partial: ok < CITIES.length,
    signalSource: hasMap && citySignals.length ? 'merged' : (citySignals.length ? 'city' : 'map'),
    count: list.length,
    alerts: list,
    signals: signalList,
  };
}

module.exports = { SOURCE, BASE, CITIES, fetchGdFire, writeJsonAtomic };
