(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.COLD_AIR_ENGINE = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 南岭山口关键站：任意两站达标（且两站间隔不超过 gateSpanHours）= 冷空气主体越过南岭
  const GATE_STATIONS = { 440200: '韶关', 441800: '清远', 441600: '河源', 441400: '梅州' };

  const RULE_VERSION = 4;
  // 关口门槛（未变，仍只有这两条，与城市口径独立维护）
  const GATE_RULES = [{ drop: 6, level: 2 }, { drop: 3, level: 3 }];
  // 城市降温通道（数值目前与关口相同，但单独一份，改城市不会动到关口）
  const CITY_DROP_RULES = [{ drop: 6, level: 2 }, { drop: 3, level: 3 }];
  const CFG = {
    gateRules: GATE_RULES,
    cityDropRules: CITY_DROP_RULES,
    cityShiftLevel: 3,   // 城市通道①：转北后风力 ≥3 级
    cityShiftHours: 2,   // 城市通道①：且维持 ≥2 小时
    openGates: 2,        // 至少两站关口达标即开启冷空气过程
    gateSpanHours: 36,   // 开启过程的两站达标时间跨度上限，避免把不同过程的达标拼在一起
    minWindSpeed: 1.6,   // 2 级风下限 m/s
    maxSpread: 45,       // 风向稳定区间 ±45°
    closeHours: 24,      // 最后一个站点转蓝后 24h 关闭过程
    keepHours: 36,       // 保留的小时序列长度
  };

  const HOUR_MS = 3600e3;
  const round1 = (v) => Math.round(v * 10) / 10;
  const toKey = (s) => `${String(s || '').trim().slice(0, 13).replace(' ', 'T')}:00`;
  const toMs = (key) => Date.parse(`${key}:00+08:00`);
  // 北京时（+08:00）时钟口径的小时加减
  const addHours = (key, hours) => new Date(toMs(key) + (hours + 8) * HOUR_MS).toISOString().slice(0, 16);

  function angleDiff(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }
  // 偏北风：北 / 东北 / 西北
  function isNorth(dir) {
    return typeof dir === 'number' && (dir <= 67.5 || dir >= 292.5);
  }
  function spread(dirs) {
    let max = 0;
    for (let i = 0; i < dirs.length; i++) {
      for (let j = i + 1; j < dirs.length; j++) max = Math.max(max, angleDiff(dirs[i], dirs[j]));
    }
    return max;
  }
  function windText(dir) {
    if (typeof dir !== 'number') return '';
    const names = ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风'];
    return names[Math.round(((dir % 360) / 45)) % 8];
  }
  function windLevel(spd) {
    const BEAUFORT = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
    let level = 0;
    while (level < BEAUFORT.length && spd >= BEAUFORT[level]) level++;
    return level;
  }

  // 以 m 为终点、满足「连续偏北风且风向不摆」的起始下标
  function runStart(series, m) {
    const cur = series[m];
    if (!cur || !isNorth(cur.dir) || !(cur.spd >= CFG.minWindSpeed)) return -1;
    let s = m;
    while (s > 0) {
      const prev = series[s - 1];
      if (!prev || !isNorth(prev.dir) || !(prev.spd >= CFG.minWindSpeed)) break;
      if (toMs(series[s].t) - toMs(prev.t) !== HOUR_MS) break;
      if (spread(series.slice(s - 1, m + 1).map((x) => x.dir)) > CFG.maxSpread) break;
      s--;
    }
    return s;
  }

  // 城市通道①：风向从非北风一次性转到偏北，且 ≥3 级并维持 ≥2 小时
  function northShift(series, index) {
    const cur = series[index];
    const prev = index > 0 ? series[index - 1] : null;
    if (!cur || !prev) return false;
    // 前一时次必须明确为非北风，且与当前只隔 1 小时，才算“一次性转北”
    if (typeof prev.dir !== 'number' || isNorth(prev.dir)) return false;
    if (toMs(cur.t) - toMs(prev.t) !== HOUR_MS) return false;
    for (let k = index; k < index + CFG.cityShiftHours; k++) {
      const point = series[k];
      if (!point || !isNorth(point.dir)) return false;
      if (!Number.isFinite(point.spd) || windLevel(point.spd) < CFG.cityShiftLevel) return false;
      if (k > index && toMs(point.t) - toMs(series[k - 1].t) !== HOUR_MS) return false;
    }
    return true;
  }

  // 单站转蓝判定：三个通道任一成立即可
  // ① 转北风：非北风一次性转偏北 + ≥3 级 + 维持 ≥2h（不管降温多少）
  // ② 24h 降温 ≥6℃ 且北风 ≥2 级
  // ③ 24h 降温 ≥3℃ 且北风 ≥3 级
  function cityReading(series, index) {
    const cur = series[index];
    const base = cur ? series.find((x) => toMs(x.t) === toMs(cur.t) - 24 * HOUR_MS) : null;
    const north = !!cur && isNorth(cur.dir);
    const level = cur && Number.isFinite(cur.spd) ? windLevel(cur.spd) : null;
    const drop = base && cur && Number.isFinite(base.temp) && Number.isFinite(cur.temp)
      ? round1(base.temp - cur.temp) : null;
    const shift = northShift(series, index);
    const hitRule = CFG.cityDropRules.find((rule) => drop != null && north && level != null
      && drop + 1e-9 >= rule.drop && level >= rule.level) || null;
    const channel = shift ? 'shift' : hitRule ? `drop${hitRule.drop}` : '';
    return {
      north,
      level,
      drop,
      baseT: base ? base.temp : null,
      t: cur ? cur.temp : null,
      shift,
      rule: hitRule,
      ok: !!channel,
      channel,
    };
  }

  // 城市首次转蓝时刻（at 严格晚于 minAt）
  function findCityQualify(series, minAt) {
    for (let m = 0; m < series.length; m++) {
      const cur = series[m];
      if (!cur || (minAt && cur.t <= minAt)) continue;
      const reading = cityReading(series, m);
      if (!reading.ok) continue;
      const s = Math.max(0, runStart(series, m));
      const rain = round1(series.slice(s, m + 1).reduce((sum, x) => sum + (x.rain || 0), 0));
      return {
        at: cur.t,
        sAt: series[s].t,
        drop: reading.drop,
        level: reading.level,
        channel: reading.channel,
        baseT: reading.baseT,
        t: cur.temp,
        rain,
        kind: rain >= 0.1 ? '锋面型南下' : '干冷南下',
      };
    }
    return null;
  }

  function gateReading(series, index) {
    const cur = series[index];
    const baseTime = cur ? toMs(cur.t) - 24 * HOUR_MS : NaN;
    const base = series.find((x) => toMs(x.t) === baseTime);
    const rawDrop = base && cur && Number.isFinite(base.temp) && Number.isFinite(cur.temp)
      ? base.temp - cur.temp : null;
    const north = !!cur && isNorth(cur.dir);
    const level = cur && Number.isFinite(cur.spd) ? windLevel(cur.spd) : null;
    const passed = rawDrop != null && north && level != null
      && CFG.gateRules.some((rule) => rawDrop + 1e-9 >= rule.drop && level >= rule.level);
    return { drop: rawDrop == null ? null : round1(rawDrop), north, level, passed };
  }

  function findGateQualify(series, minAt) {
    for (let m = 0; m < series.length; m++) {
      const cur = series[m];
      if (minAt && cur.t <= minAt) continue;
      const reading = gateReading(series, m);
      if (!reading.passed) continue;
      let s = m;
      while (s > 0) {
        const prev = series[s - 1];
        if (!isNorth(prev.dir) || !(prev.spd >= CFG.minWindSpeed)
          || toMs(series[s].t) - toMs(prev.t) !== HOUR_MS) break;
        s--;
      }
      const base = series.find((x) => toMs(cur.t) - toMs(x.t) === 24 * HOUR_MS);
      return { at: cur.t, sAt: series[s].t, drop: reading.drop, baseT: base.temp, t: cur.temp };
    }
    return null;
  }

  function prune(series) {
    if (!series.length) return series;
    const latest = toMs(series[series.length - 1].t);
    return series.filter((x) => latest - toMs(x.t) <= CFG.keepHours * HOUR_MS);
  }

  function latest(seriesList) {
    let max = '';
    for (const s of seriesList) {
      const t = s.length ? s[s.length - 1].t : '';
      if (t > max) max = t;
    }
    return max;
  }

  // 开启时刻：升序达标时间里，最早一对间隔不超过 gateSpanHours 的关口中，后一站的达标时间
  function openMoment(times) {
    for (let i = 1; i < times.length; i++) {
      if ((toMs(times[i]) - toMs(times[i - 1])) / HOUR_MS <= CFG.gateSpanHours) return times[i];
    }
    return '';
  }

  // seriesByAdcode: { adcode: [{t,temp,dir,spd,rain}] } 升序
  function buildState(seriesByAdcode, prev) {
    if (prev.ruleVersion !== RULE_VERSION) prev = {};
    const latestKey = latest(Object.values(seriesByAdcode));
    let closedAt = prev.closedAt || '';

    // 1) 南岭各关口首次达标时刻
    const gates = {};
    for (const [ad, name] of Object.entries(GATE_STATIONS)) {
      const series = seriesByAdcode[ad] || [];
      let hit = findGateQualify(series, closedAt);
      if (!hit && prev.event && prev.event.gate && prev.event.gate[ad] && prev.event.status === 'active') {
        hit = prev.event.gate[ad];
      }
      if (hit) gates[ad] = { ...hit, name };
    }
    const gateList = Object.entries(GATE_STATIONS).map(([ad]) => gates[ad]).filter(Boolean);
    const gateTimes = gateList.map((g) => g.at).sort();
    // 开启时刻 = 最早凑够两站、且两站间隔不超过 gateSpanHours 的那一对里的后一站达标时间
    const pairOpenAt = openMoment(gateTimes);

    const openedAt = prev.event && prev.event.status === 'active' ? prev.event.openedAt : '';
    const windowStart = prev.event && prev.event.status === 'active' ? prev.event.windowStart : '';

    // 2) 城市达标：三通道任一成立即转蓝，仅在事件窗口内生效
    const citySeries = Object.entries(seriesByAdcode);
    const cityHitAfter = (series, minAt) => (series.length ? findCityQualify(series, minAt) : null);

    let status = 'watching';
    let event = null;

    if (openedAt) {
      // 事件进行中：沿用旧蓝色，并吸收新达标城市
      const blues = { ...(prev.event.blues || {}) };
      for (const [ad, series] of citySeries) {
        const hit = cityHitAfter(series, windowStart);
        if (hit && (!blues[ad] || hit.at < blues[ad].at)) blues[ad] = hit;
      }
      const times = Object.values(blues).map((b) => b.at).sort();
      const lastArrivalAt = times.length ? times[times.length - 1] : prev.event.lastArrivalAt;
      const closesAt = lastArrivalAt ? addHours(lastArrivalAt, CFG.closeHours) : '';
      const closed = closesAt && latestKey >= closesAt;
      if (closed) {
        closedAt = closesAt;
        status = 'watching';
        event = null;
        // 过程结束当帧即复位关口，四个关口回到未达标状态
        for (const ad of Object.keys(gates)) delete gates[ad];
      } else {
        status = 'active';
        event = {
          status: 'active',
          openedAt,
          windowStart,
          lastArrivalAt,
          closesAt,
          gate: prev.event.gate,
          blues,
        };
      }
    }

    if (status !== 'active' && gateList.length >= CFG.openGates && pairOpenAt) {
      const fresh = gateList.every((g) => !closedAt || g.at > closedAt);
      if (fresh) {
        // 过程起点 = 最早达标关口转北风的时刻，允许开过程前的同过程达标一并转蓝
        const startAt = gateList.map((g) => g.sAt || g.at).sort()[0];
        const blues = {};
        for (const [ad, series] of citySeries) {
          const hit = cityHitAfter(series, startAt);
          if (hit) blues[ad] = hit;
        }
        const times = Object.values(blues).map((b) => b.at).sort();
        const lastArrivalAt = times.length ? times[times.length - 1] : pairOpenAt;
        const closesAt = addHours(lastArrivalAt, CFG.closeHours);
        if (latestKey < closesAt) {
          status = 'active';
          event = {
            status: 'active',
            openedAt: pairOpenAt,
            windowStart: startAt,
            lastArrivalAt,
            closesAt,
            gate: gates,
            blues,
          };
        }
      }
    }

    // 3) 输出每站状态
    const cities = {};
    for (const [ad, series] of citySeries) {
      const hit = event && event.blues[ad];
      const cur = series[series.length - 1] || {};
      const back3 = series.filter((x) => toMs(cur.t) - toMs(x.t) <= 3 * HOUR_MS)[0];
      const tempNow = cur.temp != null ? cur.temp : null;
      const drop3h = back3 && back3.temp != null && tempNow != null ? round1(back3.temp - tempNow) : 0;
      cities[ad] = hit
        ? {
            status: 'arrived', at: hit.at, drop: hit.drop, level: hit.level, channel: hit.channel,
            rain: hit.rain, kind: hit.kind, t: tempNow, dir: cur.dir, spd: cur.spd,
          }
        : {
            status: 'pending',
            t: tempNow,
            dir: cur.dir,
            spd: cur.spd,
            wind: windText(cur.dir),
            level: typeof cur.spd === 'number' ? windLevel(cur.spd) : null,
            drop3h,
            rain: typeof cur.rain === 'number' ? cur.rain : 0,
          };
    }

    const gateOut = {};
    for (const [ad, name] of Object.entries(GATE_STATIONS)) {
      const g = (event && event.gate && event.gate[ad]) || gates[ad];
      gateOut[ad] = g ? { name, passed: true, at: g.at, drop: g.drop, t: g.t } : { name, passed: false };
    }

    const arrived = Object.values(cities).filter((c) => c.status === 'arrived').length;
    const gatePassed = Object.values(gateOut).filter((g) => g.passed).length;

    return {
      source: 'nmc',
      ruleVersion: RULE_VERSION,
      updatedAt: latestKey,
      event: event || {
        status: 'watching',
        openedAt: '',
        windowStart: '',
        lastArrivalAt: '',
        closesAt: '',
        gate: gateOut,
        blues: {},
      },
      gate: gateOut,
      stats: { arrived, pending: Object.keys(cities).length - arrived, gatePassed },
      closedAt,
      cities,
      series: seriesByAdcode,
    };
  }

  return {
    CFG,
    RULE_VERSION,
    GATE_STATIONS,
    GATE_RULES,
    CITY_DROP_RULES,
    openMoment,
    buildState,
    gateReading,
    findGateQualify,
    cityReading,
    findCityQualify,
    northShift,
    runStart,
    isNorth,
    windText,
    windLevel,
    prune,
    toKey,
    toMs,
    addHours,
    round1,
  };
});
