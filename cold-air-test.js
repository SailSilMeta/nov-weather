(function () {
  'use strict';

  const host = location.hostname;
  const LOCAL = host === 'localhost' || host === '127.0.0.1' || host === '::1'
    || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  const params = new URLSearchParams(location.search);
  // 预览“两站关口达标即开启过程”的效果：本地/内网地址后加 ?gatePreview=1（单站）或 ?gatePreview=2（两站开启）
  if (LOCAL && params.get('gatePreview')) {
    previewGates(Number(params.get('gatePreview')));
    return;
  }
  // 默认隐藏，需要调试时在本地/内网地址后加 ?coldTest=1（或 ?coldLab=1）临时调出
  const labOn = params.get('coldTest') === '1' || params.get('coldLab') === '1';
  if (!LOCAL || !labOn || window.COLD_AIR_LAB) return;

  const $ = (id) => document.getElementById(id);
  const launchEl = $('coldLabLaunch');
  const panelEl = $('coldLabPanel');
  if (!launchEl || !panelEl) return;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(src));
      document.body.appendChild(s);
    });
  }

  // 仅供本机预览：按 ?gatePreview=1|2 注入「单站达标 / 两站达标开启过程」的快照
  function previewGates(count) {
    const view = window.COLD_AIR_VIEW;
    const base = window.COLD_AIR;
    if (!view || !base || !base.cities) return;
    const at = '2026-12-08T16:00';
    const gate = {
      '440200': { name: '韶关', passed: true, at, drop: 6.8, t: 12.4 },
      '441800': { name: '清远', passed: count !== 1, ...(count !== 1 ? { at: '2026-12-08T17:00', drop: 5.2, t: 13.6 } : {}) },
      '441600': { name: '河源', passed: false },
      '441400': { name: '梅州', passed: false },
    };
    const cities = {};
    for (const [ad, city] of Object.entries(base.cities)) cities[ad] = { ...city, status: 'pending' };

    if (count !== 1) {
      // 过程已开启：两站所在地已抵达，广州随后降温转蓝，其余城市仍待抵达
      cities['440200'] = { ...cities['440200'], status: 'arrived', at, drop: 6.8, rain: 0, kind: '干冷南下', t: 12.4 };
      cities['441800'] = { ...cities['441800'], status: 'arrived', at: '2026-12-08T17:00', drop: 5.2, rain: 0, kind: '干冷南下', t: 13.6 };
      cities['440100'] = { ...cities['440100'], status: 'arrived', at: '2026-12-08T18:00', drop: 4.2, rain: 1.2, kind: '锋面型南下', t: 15.8 };
    }

    const total = Object.keys(cities).length;
    const arrived = Object.values(cities).filter((c) => c.status === 'arrived').length;
    const gatePassed = Object.values(gate).filter((g) => g.passed).length;
    view.setState({
      ...base,
      updatedAt: '2026-12-08T18:00',
      event: count !== 1
        ? {
            status: 'active', openedAt: '2026-12-08T17:00', windowStart: at,
            lastArrivalAt: '2026-12-08T18:00', closesAt: '2026-12-09T18:00', gate, blues: {},
          }
        : { status: 'watching', openedAt: '', windowStart: '', lastArrivalAt: '', closesAt: '', gate, blues: {} },
      gate,
      stats: { arrived, pending: total - arrived, gatePassed },
      cities,
    });
  }

  async function boot() {
    try {
      if (!window.COLD_AIR_ENGINE) await loadScript('cold-air-engine.js');
      if (!window.COLD_AIR_DEMO) await loadScript('data/cold-air-demo.js');
    } catch (e) {
      return;
    }
    if (!window.COLD_AIR_ENGINE || !window.COLD_AIR_DEMO || !window.COLD_AIR_VIEW) return;
    window.COLD_AIR_LAB = mount();
  }

  function mount() {
    const engine = window.COLD_AIR_ENGINE;
    const demo = window.COLD_AIR_DEMO;
    const view = window.COLD_AIR_VIEW;
    const { CFG, GATE_STATIONS, buildState, gateReading, runStart, round1, windText, windLevel, addHours } = engine;
    if (!demo || !demo.series || !demo.hours) return null;

    const clone = (obj) => JSON.parse(JSON.stringify(obj));
    const baseSeries = clone(demo.series);
    let series = clone(demo.series);
    let states = [];
    let frame = 0;
    let span = demo.hours;
    let speed = 1;
    let mode = 'demo';
    let timer = null;
    let panelScroll = 0;
    // 手动判定：ad -> 'arrived' | 'pending'，只覆盖展示状态，不回灌引擎序列
    const forced = new Map();

    const features = ((window.MAP_DATA && window.MAP_DATA.cities && window.MAP_DATA.cities.features) || [])
      .filter((f) => String(f.properties.provinceAdcode) === '440000');
    const cityMeta = new Map();
    for (const f of features) {
      cityMeta.set(String(f.properties.adcode), { short: f.properties.short || f.properties.name });
    }
    const adcodes = Object.keys(series).sort((a, b) => {
      const na = (cityMeta.get(a) || {}).short || a;
      const nb = (cityMeta.get(b) || {}).short || b;
      return na.localeCompare(nb, 'zh-Hans-CN');
    });
    const total = adcodes.length;
    const lastFrame = demo.hours - 1;

    const pad = (n) => String(n).padStart(2, '0');
    function fmtTime(at) {
      if (!at) return '—';
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})/.exec(at);
      return m ? `${Number(m[2])}月${Number(m[3])}日 ${pad(m[4])}时` : at;
    }
    const timeAt = (f) => (series[adcodes[0]] && series[adcodes[0]][f] ? series[adcodes[0]][f].t : '');
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

    function buildThrough(f) {
      if (!span || f < 0) return;
      states = states.slice(0, Math.min(states.length, f + 1));
      let prev = states.length ? states[states.length - 1] : {};
      for (let h = states.length; h <= f; h++) {
        const sliced = {};
        for (const ad of adcodes) {
          const arr = series[ad];
          const end = h + 1;
          sliced[ad] = arr.slice(Math.max(0, h - span), end);
        }
        const st = buildState(sliced, prev);
        states.push(st);
        prev = st;
      }
    }

    function currentState() {
      if (mode === 'live') return forcedState(window.COLD_AIR || null);
      buildThrough(frame);
      return forcedState(states[frame] || null);
    }

    // 把手动判定套在引擎输出上：城市色块、关口三角、城市计数同步，满两站即合成开启过程
    function forcedState(st) {
      if (!st || !forced.size) return st;
      const stamp = mode === 'live' ? ((window.COLD_AIR || {}).updatedAt || '') : (timeAt(frame) || '');
      const gate = { ...(st.gate || (st.event && st.event.gate) || {}) };
      const cities = { ...(st.cities || {}) };
      for (const [ad, want] of forced) {
        const base = cities[ad] || {};
        const name = (cityMeta.get(ad) || {}).short || ad;
        if (GATE_STATIONS[ad]) {
          gate[ad] = want === 'arrived'
            ? {
                name,
                passed: true,
                at: (gate[ad] && gate[ad].passed && gate[ad].at) || stamp,
                drop: base.drop != null ? base.drop : 5,
                t: base.t == null ? null : base.t,
              }
            : { name, passed: false };
        }
        cities[ad] = want === 'arrived'
          ? {
              ...base,
              status: 'arrived',
              at: (base.status === 'arrived' && base.at) || stamp,
              drop: base.drop != null ? base.drop : 3,
              rain: base.rain || 0,
              kind: base.kind || '手动判定',
            }
          : { ...base, status: 'pending' };
      }

      const arrived = Object.values(cities).filter((c) => c && c.status === 'arrived').length;
      const gatePassed = Object.values(gate).filter((g) => g && g.passed).length;
      const need = CFG.openGates || 2;

      let event = { ...(st.event || { status: 'watching' }) };
      if (gatePassed < need && event.status === 'active') {
        event = { ...event, status: 'watching', openedAt: '', windowStart: '', lastArrivalAt: '', closesAt: '' };
      } else if (gatePassed >= need && event.status !== 'active') {
        const gateTimes = Object.values(gate).filter((g) => g && g.passed && g.at).map((g) => g.at).sort();
        const openedAt = gateTimes[1] || gateTimes[0] || stamp;
        const lastArrivalAt = Object.values(cities).map((c) => c && c.at).filter(Boolean).sort().pop() || openedAt;
        event = {
          status: 'active',
          openedAt,
          windowStart: gateTimes[0] || openedAt,
          lastArrivalAt,
          closesAt: addHours(lastArrivalAt, CFG.closeHours),
          gate,
          blues: {},
        };
      }

      return {
        ...st,
        event,
        gate,
        cities,
        stats: { ...(st.stats || {}), arrived, pending: Object.keys(cities).length - arrived, gatePassed },
      };
    }

    function widgetState() {
      const st = currentState();
      return {
        st,
        event: (st && st.event) || { status: 'watching' },
        gate: (st && (st.gate || (st.event && st.event.gate))) || {},
        cities: (st && st.cities) || {},
        active: !!(st && st.event && st.event.status === 'active'),
      };
    }

    function invalidate(from) {
      states = states.slice(0, Math.max(0, from));
    }

    function selectedAd() {
      const sel = $('coldLabCity');
      return sel && series[sel.value] ? sel.value : adcodes[0];
    }

    function stopPlay() {
      if (timer) clearInterval(timer);
      timer = null;
      const btn = $('coldLabPlay');
      if (btn) {
        btn.textContent = '播放';
        btn.classList.remove('is-playing');
      }
    }

    function startPlay() {
      if (mode !== 'demo') return;
      stopPlay();
      if (frame >= lastFrame) setFrame(0);
      const btn = $('coldLabPlay');
      if (btn) {
        btn.textContent = '暂停';
        btn.classList.add('is-playing');
      }
      timer = setInterval(() => {
        if (frame >= lastFrame) {
          stopPlay();
          return;
        }
        setFrame(frame + 1);
      }, 1000 / speed);
    }

    function setFrame(f) {
      frame = clamp(Math.round(f), 0, lastFrame);
      renderFrame();
    }

    function renderFrame() {
      if (mode === 'demo') buildThrough(frame);
      const range = $('coldLabRange');
      if (range) range.value = String(frame);
      const clock = $('coldLabClock');
      if (clock) clock.textContent = mode === 'live' ? fmtTime((window.COLD_AIR || {}).updatedAt) : fmtTime(timeAt(frame));
      const ws = widgetState();
      const badge = $('coldLabBadge');
      if (badge) {
        badge.textContent = mode === 'live' ? '实况' : (ws.active ? '过程进行中' : '监测中');
        badge.classList.toggle('is-arrived', ws.active);
      }
      const stEl = $('coldLabState');
      if (stEl) {
        stEl.textContent = mode === 'live' ? '实况' : (ws.active ? '进行中' : '监测中');
        stEl.classList.toggle('is-live', mode === 'live' || ws.active);
      }
      const foot = $('coldLabFoot');
      if (foot) foot.textContent = mode === 'live' ? '实况快照 · 只读' : '演示数据 · 不影响线上';
      const frameEl = $('coldLabFrame');
      if (frameEl) frameEl.textContent = mode === 'live' ? '实况' : `帧 ${frame + 1}/${demo.hours}`;

      view.setState(currentState());
      renderMarks();
      renderVerdict();
      renderFields();
      renderControls();
    }

    function renderMarks() {
      const box = $('coldLabMarks');
      if (!box) return;
      box.innerHTML = (demo.marks || []).map((m, i) => {
        const cls = mode === 'live' ? 'is-past' : (frame > m.frame ? 'is-past' : frame === m.frame ? 'is-on' : '');
        return `<button class="ct-mark ${cls}" type="button" data-mark="${i}"><i>${m.frame}h</i>${m.label}</button>`;
      }).join('');
    }

    function renderVerdict() {
      const list = $('coldLabVerdict');
      const checks = $('coldLabChecks');
      const note = $('coldLabNote');
      if (!list || !checks) return;
      const ws = widgetState();
      const st = ws.st;
      const gatePassed = Object.keys(GATE_STATIONS).filter((ad) => ws.gate[ad] && ws.gate[ad].passed).length;
      const arrived = Object.values(ws.cities).filter((c) => c.status === 'arrived').length;
      const rows = st ? [
        ['事件状态', ws.active ? '进行中' : '监测中'],
        ['过程开启', fmtTime(ws.event.openedAt)],
        ['南岭关口', `${gatePassed}/4`],
        ['已转蓝', `${arrived}/${total}`],
        ['预计关闭', fmtTime(ws.event.closesAt)],
      ] : [['数据', mode === 'live' ? '实况快照未就绪' : '演示数据未就绪']];
      list.innerHTML = rows.map(([k, v]) => `<li><span>${k}</span><b>${v}</b></li>`).join('');

      if (mode === 'live') {
        checks.innerHTML = '<span class="ct-check">实况只读</span>';
      } else {
        const ad = selectedAd();
        const city = ws.cities[ad];
        const name = (cityMeta.get(ad) || {}).short || ad;
        let items;
        if (GATE_STATIONS[ad]) {
          const arr = (st && st.series[ad]) || [];
          const reading = gateReading(arr, arr.length - 1);
          const cur = arr[arr.length - 1];
          const wind = cur ? windText(cur.dir) : '';
          const passed = !!(ws.gate[ad] && ws.gate[ad].passed);
          items = [
            [`${name} ${wind || '风向缺测'} ${reading.level == null ? '风力缺测' : `${reading.level}级`}`, reading.north && reading.level >= 2],
            [reading.drop == null ? '缺少24h对比气温' : `24h${reading.drop >= 0 ? '降温' : '升温'} ${Math.abs(reading.drop)}℃`, reading.drop != null],
            [CFG.gateRules.map((rule) => `24h降温≥${rule.drop}℃ + 北风≥${rule.level}级`).join('，或 '), reading.passed],
            [passed ? '关口已达标' : '关口未达标', passed],
          ];
        } else {
          const arr = series[ad] || [];
          const idx = Math.min(frame, arr.length - 1);
          const s = arr.length ? runStart(arr, idx) : -1;
          const northH = s >= 0 ? idx - s + 1 : 0;
          let steady = s >= 0;
          if (steady) {
            for (let k = s + 1; k <= idx; k++) {
              if (arr[k].temp == null || arr[k - 1].temp == null || arr[k].temp > arr[k - 1].temp + 0.05) {
                steady = false;
                break;
              }
            }
          }
          const steadyH = steady ? idx - s + 1 : 0;
          const base = s > 0 ? arr[s - 1] : null;
          const hasBase = !!(base && base.temp != null && arr[idx] && arr[idx].temp != null);
          const drop = hasBase ? round1(base.temp - arr[idx].temp) : 0;
          const orig = (baseSeries[ad] || [])[idx];
          const manual = orig && orig.temp != null && arr[idx] && arr[idx].temp != null ? round1(orig.temp - arr[idx].temp) : 0;
          const natural = idx >= 3 && arr[idx - 3] && arr[idx - 3].temp != null && arr[idx].temp != null
            ? round1(arr[idx - 3].temp - arr[idx].temp) : 0;
          const observed = Math.abs(manual) >= 0.1 ? manual : natural;
          const need = CFG.cityDrop;
          const kind = arr.slice(Math.max(0, s), idx + 1).reduce((sum, x) => sum + (x.rain || 0), 0) >= 0.1 ? '锋面型' : '干冷';
          const dropLabel = hasBase
            ? `降温 ${drop}℃ / ≥${need}℃`
            : observed >= 0 ? `降温 ${observed}℃ · 待北风` : `升温 ${Math.abs(observed)}℃ · 待北风`;
          items = [
            [`${name} 北风 ${northH}h / 3h`, northH >= CFG.windHours],
            [`不回升 ${steadyH}h / 4h`, steadyH >= CFG.tempHours],
            [dropLabel, hasBase && drop >= need],
            [`${kind}${city && city.status === 'arrived' ? ' · 已转蓝' : ''}`, !!(city && city.status === 'arrived')],
          ];
        }
        checks.innerHTML = items.map(([label, ok]) => `<span class="ct-check${ok ? ' is-ok' : ''}">${label}</span>`).join('');
      }

      if (note) {
        const manual = forced.size ? ` · 手动判定 ${forced.size} 市` : '';
        note.textContent = mode === 'live'
          ? `实况快照 · 手动判定可用${manual}`
          : `由 cold-air-engine.js 逐帧重算${span === demo.hours ? ' · 与线上判定一致' : ` · 输入窗口 ${span}h`}${manual}`;
      }
    }

    function renderFields() {
      const ad = selectedAd();
      const arr = series[ad] || [];
      const idx = Math.min(frame, arr.length - 1);
      const cur = mode === 'live' ? null : arr[idx];
      const fields = [
        ['coldLabTemp', 'coldLabTempVal', cur && cur.temp != null ? cur.temp : 20,
          cur && cur.temp != null ? `${cur.temp.toFixed(1)}℃` : '—'],
        ['coldLabDir', 'coldLabDirVal', cur && cur.dir != null ? cur.dir : 180,
          cur && cur.dir != null ? `${Math.round(cur.dir)}° ${windText(cur.dir)}` : '—'],
        ['coldLabSpd', 'coldLabSpdVal', cur && cur.spd != null ? cur.spd : 3,
          cur && cur.spd != null ? `${cur.spd.toFixed(1)} m/s · ${windLevel(cur.spd)}级` : '—'],
        ['coldLabRain', 'coldLabRainVal', cur && cur.rain != null ? cur.rain : 0,
          cur && cur.rain != null ? `${cur.rain.toFixed(1)} mm` : '—'],
      ];
      for (const [inputId, valId, value, text] of fields) {
        const input = $(inputId);
        const val = $(valId);
        if (input) input.value = String(value);
        if (val) val.textContent = text;
      }
    }

    function renderControls() {
      const live = mode === 'live';
      const range = $('coldLabRange');
      if (range) {
        range.disabled = live;
        range.value = String(frame);
      }
      for (const id of ['coldLabPrev', 'coldLabNext', 'coldLabSpeed']) {
        const el = $(id);
        if (el) el.disabled = live;
      }
      for (const id of ['coldLabTemp', 'coldLabDir', 'coldLabSpd', 'coldLabRain', 'coldLabCity', 'coldLabReset', 'coldLabClear']) {
        const el = $(id);
        if (el) el.disabled = live;
      }
      // 手动判定在实况与演示下都可用：只覆盖展示，不改原始序列
      const want = markSel ? forced.get(markSel.value) : null;
      const arrivedBtn = $('coldLabMarkArrived');
      const pendingBtn = $('coldLabMarkPending');
      if (arrivedBtn) arrivedBtn.classList.toggle('is-on', want === 'arrived');
      if (pendingBtn) pendingBtn.classList.toggle('is-on', want === 'pending');
      const resetMark = $('coldLabMarkReset');
      if (resetMark) resetMark.disabled = !forced.size;
      const liveBtn = $('coldLabLive');
      if (liveBtn) liveBtn.textContent = live ? '返回演示' : '回到实况';
      if (live) stopPlay();
      const play = $('coldLabPlay');
      if (play) play.disabled = live;
      for (const btn of document.querySelectorAll('#coldLabSpan button')) {
        btn.classList.toggle('is-on', Number(btn.dataset.span) === span);
        btn.disabled = live;
      }
    }

    function applyChange(key, raw) {
      if (mode !== 'demo') return;
      const ad = selectedAd();
      const arr = series[ad];
      if (!arr || !arr[frame]) return;
      if (key === 'temp') {
        const delta = round1(raw - arr[frame].temp);
        for (let i = frame; i < arr.length; i++) {
          arr[i].temp = arr[i].temp == null ? raw : clamp(round1(arr[i].temp + delta), -20, 45);
        }
      } else if (key === 'dir') {
        const dir = raw >= 360 ? 0 : Math.round(raw);
        for (let i = frame; i < arr.length; i++) arr[i].dir = dir;
      } else {
        const v = round1(raw);
        for (let i = frame; i < arr.length; i++) arr[i][key] = v;
      }
      invalidate(frame);
      renderFrame();
    }

    function resetStation() {
      const ad = selectedAd();
      series[ad] = clone(baseSeries[ad]);
      invalidate(frame);
      renderFrame();
    }

    function clearAll() {
      series = clone(baseSeries);
      invalidate(frame);
      renderFrame();
    }

    function setMode(next) {
      mode = next;
      stopPlay();
      if (mode === 'demo') {
        states = [];
        buildThrough(frame);
      }
      renderFrame();
    }

    function setSpan(next) {
      if (mode !== 'demo') return;
      span = next;
      states = [];
      buildThrough(frame);
      renderFrame();
    }

    function openPanel() {
      panelEl.classList.add('is-mounted');
      panelEl.setAttribute('aria-hidden', 'false');
      launchEl.classList.add('is-on');
      launchEl.setAttribute('aria-expanded', 'true');
      requestAnimationFrame(() => {
        panelEl.classList.add('is-open');
        const body = panelEl.querySelector('.ct-body');
        if (body) body.scrollTop = panelScroll;
      });
      renderFrame();
    }

    function closePanel() {
      stopPlay();
      const body = panelEl.querySelector('.ct-body');
      if (body) panelScroll = body.scrollTop;
      // 关闭只收起面板，保留当前演示状态，方便在手机上直接看首页卡的结果
      panelEl.classList.remove('is-open');
      panelEl.setAttribute('aria-hidden', 'true');
      launchEl.classList.remove('is-on');
      launchEl.setAttribute('aria-expanded', 'false');
      setTimeout(() => {
        if (!panelEl.classList.contains('is-open')) panelEl.classList.remove('is-mounted');
      }, 300);
    }

    const citySel = $('coldLabCity');
    if (citySel) {
      citySel.innerHTML = adcodes.map((ad) => {
        const name = (cityMeta.get(ad) || {}).short || ad;
        return `<option value="${ad}">${name}${GATE_STATIONS[ad] ? '（关口）' : ''}</option>`;
      }).join('');
      if (series['440100']) citySel.value = '440100';
      citySel.addEventListener('change', () => {
        renderFields();
        renderVerdict();
      });
    }

    const markSel = $('coldLabMarkCity');
    if (markSel) {
      markSel.innerHTML = adcodes.map((ad) => {
        const name = (cityMeta.get(ad) || {}).short || ad;
        return `<option value="${ad}">${name}${GATE_STATIONS[ad] ? '（关口）' : ''}</option>`;
      }).join('');
      if (series['440100']) markSel.value = '440100';
      markSel.addEventListener('change', renderControls);
    }

    function markSelected(want) {
      if (!markSel || !markSel.value) return;
      forced.set(markSel.value, want);
      renderFrame();
    }

    const range = $('coldLabRange');
    if (range) {
      range.max = String(lastFrame);
      range.addEventListener('input', () => {
        if (mode !== 'demo') return;
        stopPlay();
        setFrame(Number(range.value));
      });
    }

    const playBtn = $('coldLabPlay');
    if (playBtn) playBtn.addEventListener('click', () => {
      if (mode !== 'demo') return;
      if (timer) stopPlay();
      else startPlay();
    });

    const prevBtn = $('coldLabPrev');
    if (prevBtn) prevBtn.addEventListener('click', () => {
      stopPlay();
      setFrame(frame - 1);
    });
    const nextBtn = $('coldLabNext');
    if (nextBtn) nextBtn.addEventListener('click', () => {
      stopPlay();
      setFrame(frame + 1);
    });

    const speedBtn = $('coldLabSpeed');
    if (speedBtn) speedBtn.addEventListener('click', () => {
      speed = speed === 1 ? 2 : speed === 2 ? 4 : 1;
      speedBtn.textContent = `${speed}×`;
      if (timer) startPlay();
    });

    const marks = $('coldLabMarks');
    if (marks) marks.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-mark]');
      if (!btn) return;
      const mark = (demo.marks || [])[Number(btn.dataset.mark)];
      if (!mark) return;
      stopPlay();
      if (mode !== 'demo') setMode('demo');
      setFrame(mark.frame);
    });

    const bindings = [
      ['coldLabTemp', 'temp'],
      ['coldLabDir', 'dir'],
      ['coldLabSpd', 'spd'],
      ['coldLabRain', 'rain'],
    ];
    for (const [id, key] of bindings) {
      const input = $(id);
      if (input) input.addEventListener('input', () => applyChange(key, Number(input.value)));
    }

    const resetBtn = $('coldLabReset');
    if (resetBtn) resetBtn.addEventListener('click', resetStation);
    const clearBtn = $('coldLabClear');
    if (clearBtn) clearBtn.addEventListener('click', clearAll);

    const markArrivedBtn = $('coldLabMarkArrived');
    if (markArrivedBtn) markArrivedBtn.addEventListener('click', () => markSelected('arrived'));
    const markPendingBtn = $('coldLabMarkPending');
    if (markPendingBtn) markPendingBtn.addEventListener('click', () => markSelected('pending'));
    const markResetBtn = $('coldLabMarkReset');
    if (markResetBtn) markResetBtn.addEventListener('click', () => {
      forced.clear();
      renderFrame();
    });

    const spanBox = $('coldLabSpan');
    if (spanBox) spanBox.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-span]');
      if (btn) setSpan(Number(btn.dataset.span));
    });

    const liveBtn = $('coldLabLive');
    if (liveBtn) liveBtn.addEventListener('click', () => setMode(mode === 'live' ? 'demo' : 'live'));

    launchEl.addEventListener('click', () => {
      if (panelEl.classList.contains('is-open')) closePanel();
      else openPanel();
    });
    const closeBtn = $('coldLabClose');
    if (closeBtn) closeBtn.addEventListener('click', closePanel);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && panelEl.classList.contains('is-open')) closePanel();
    });

    buildThrough(0);
    launchEl.classList.add('is-ready');
    renderFrame();

    return {
      open: openPanel,
      close: closePanel,
      setFrame,
      getFrame: () => frame,
      setSpan,
      setMode,
      getMode: () => mode,
    };
  }

  boot();
})();
