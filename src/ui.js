// UI 构建与绑定
export function setupUI(cfg) {
  const { state } = cfg;
  const $ = (id) => document.getElementById(id);

  // ---- 主题预设 ----
  const presetBox = $('presets');
  presetBox.innerHTML = '';
  cfg.themes.forEach((t) => {
    const b = document.createElement('button');
    b.className = 'preset' + (t.id === state.themeId ? ' on' : '');
    b.dataset.id = t.id;
    b.innerHTML = `<span class="pe">${t.emoji}</span><span class="pn">${t.name}</span>`;
    b.title = t.desc;
    b.addEventListener('click', () => {
      presetBox.querySelectorAll('.preset').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      cfg.onTheme(t.id);
    });
    presetBox.appendChild(b);
  });

  // ---- 滑块的推荐默认值（刻度 + 吸附） ----
  const DEFAULTS = {
    density: 48000, turns: 2.6, size: 1.0, bloom: 0.45,
    hue: 0, dust: 0.6, spin: 0.25, sens: 1.2, morph: 1.0,
  };

  // ---- 滑块 ----
  const sliders = [
    ['density', 's-density', 'v-density', cfg.onDensity, (v) => v],
    ['turns', 's-turns', 'v-turns', cfg.onTurns, (v) => v.toFixed(1)],
    ['size', 's-size', 'v-size', cfg.onSize, (v) => v.toFixed(2)],
    ['bloom', 's-bloom', 'v-bloom', cfg.onBloom, (v) => v.toFixed(2)],
    ['hue', 's-hue', 'v-hue', cfg.onHue, (v) => v.toFixed(2)],
    ['dust', 's-snow', 'v-snow', cfg.onDust, (v) => v.toFixed(2)],
    ['spin', 's-spin', 'v-spin', cfg.onSpin, (v) => v.toFixed(2)],
    ['sens', 's-sens', 'v-sens', cfg.onSens, (v) => v.toFixed(1)],
    ['morph', 's-morph', 'v-morph', cfg.onMorphK, (v) => v.toFixed(2)],
    ['beauty', 's-beauty', 'v-beauty', cfg.onBeauty, (v) => v.toFixed(2)],
  ];
  const handlers = {};
  sliders.forEach(([key, sid, vid, fn, fmt]) => {
    const input = $(sid), label = $(vid);
    handlers[key] = { input, label, fmt };

    // 在滑轨上画一个"推荐值"刻度
    const def = DEFAULTS[key];
    if (def !== undefined) {
      const min = parseFloat(input.min), max = parseFloat(input.max);
      const pct = ((def - min) / (max - min)) * 100;
      const wrap = document.createElement('div');
      wrap.className = 'slider-track';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      const tick = document.createElement('i');
      tick.className = 'slider-tick';
      tick.style.left = pct + '%';
      tick.title = '推荐值 ' + fmt(def);
      wrap.appendChild(tick);
      handlers[key].tick = tick;
      handlers[key].def = def;
    }

    input.addEventListener('input', () => {
      let v = parseFloat(input.value);
      const min = parseFloat(input.min), max = parseFloat(input.max);
      const d = handlers[key].def;
      // 拖到推荐值附近自动吸附
      if (d !== undefined && Math.abs(v - d) <= (max - min) * 0.025) {
        v = d;
        if (parseFloat(input.value) !== d) input.value = d;
        label.classList.add('snapped');
        clearTimeout(handlers[key].snapTimer);
        handlers[key].snapTimer = setTimeout(() => label.classList.remove('snapped'), 700);
      }
      label.textContent = fmt(v);
      fn(v);
    });
  });

  // 一键回到推荐值
  const resetBtn = document.getElementById('btn-reset-params');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      Object.entries(DEFAULTS).forEach(([key, def]) => {
        const h = handlers[key];
        if (!h) return;
        h.input.value = def;
        h.label.textContent = h.fmt(def);
        h.label.classList.add('snapped');
        clearTimeout(h.snapTimer);
        h.snapTimer = setTimeout(() => h.label.classList.remove('snapped'), 700);
      });
      cfg.onResetParams && cfg.onResetParams(DEFAULTS);
    });
  }

  // ---- 粒子形态 ----
  const formBox = $('form-mode');
  if (formBox) {
    formBox.querySelectorAll('[data-form]').forEach((b) => {
      b.addEventListener('click', () => {
        formBox.querySelectorAll('[data-form]').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        cfg.onFormation(parseInt(b.dataset.form, 10));
      });
    });
  }

  // ---- 照片 ----
  $('btn-photo').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async (e) => {
    const n = await cfg.onPhotos(e.target.files);
    if (n) toastMsg(`已加入 ${n} 张照片`);
    e.target.value = '';
  });
  $('btn-demo').addEventListener('click', () => cfg.onDemoPhotos());

  const modeBox = $('photo-mode');
  modeBox.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      modeBox.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      cfg.onPhotoMode(b.dataset.mode);
    });
  });

  // ---- 摄像头小窗 / 开场动画 ----
  $('btn-cam').addEventListener('click', () => cfg.onCamToggle());
  $('btn-beauty').addEventListener('click', () => cfg.onBeautyToggle());
  $('btn-intro').addEventListener('click', () => cfg.onIntroToggle());

  // ---- 手写祝福语 ----
  $('btn-write').addEventListener('click', () => cfg.onWriting());

  // ---- 单指写字手势开关（默认关）----
  let writeGestureOn = false;
  const btnWG = $('btn-write-gesture');
  btnWG.addEventListener('click', () => {
    writeGestureOn = !writeGestureOn;
    btnWG.classList.toggle('on', writeGestureOn);
    btnWG.textContent = '☝️ 单指写字手势：' + (writeGestureOn ? '开' : '关');
    cfg.onWritingGesture(writeGestureOn);
  });

  // ---- 照片管理（缩略图：删除 / 追加） ----
  const tray = $('photo-tray');
  let pendingDelete = -1;
  let pendingTimer = null;

  function refreshTray() {
    if (!tray) return;
    const list = cfg.getPhotos ? cfg.getPhotos() : [];
    tray.innerHTML = '';
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'pt-empty';
      empty.textContent = '还没有照片，点下面的 ＋ 添加';
      tray.appendChild(empty);
    }
    list.forEach((canvas, i) => {
      const cell = document.createElement('div');
      cell.className = 'pt-item';
      cell.title = '点击右下角 × 删除';
      const img = document.createElement('img');
      try { img.src = canvas.toDataURL('image/jpeg', 0.55); } catch (e) { /* ignore */ }
      cell.appendChild(img);

      const del = document.createElement('button');
      del.className = 'pt-del';
      del.textContent = '✕';
      del.title = '删除这张';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        // 两段式删除：第一次点变红，再点一次才真删
        if (pendingDelete !== i) {
          pendingDelete = i;
          tray.querySelectorAll('.pt-item').forEach((n) => n.classList.remove('confirm'));
          cell.classList.add('confirm');
          del.textContent = '删';
          clearTimeout(pendingTimer);
          pendingTimer = setTimeout(() => {
            pendingDelete = -1;
            cell.classList.remove('confirm');
            del.textContent = '✕';
          }, 2600);
          return;
        }
        clearTimeout(pendingTimer);
        pendingDelete = -1;
        cfg.onDeletePhoto && cfg.onDeletePhoto(i);
      });
      cell.appendChild(del);
      tray.appendChild(cell);
    });

    if (list.length < 9) {
      const add = document.createElement('div');
      add.className = 'pt-add';
      add.textContent = '＋';
      add.title = '继续添加照片';
      add.addEventListener('click', () => cfg.onAddPhoto && cfg.onAddPhoto());
      tray.appendChild(add);
    }
  }

  // ---- 手势 ----
  const btnHand = $('btn-hand');
  btnHand.addEventListener('click', () => cfg.onHandToggle());

  // ---- 出片 ----
  $('btn-shot').addEventListener('click', () => cfg.onShot());
  $('btn-full').addEventListener('click', () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen();
    else document.exitFullscreen();
  });
  $('btn-hide').addEventListener('click', () => document.body.classList.add('hide-ui'));

  // ---- 祝福语 ----
  const greetInput = $('greet-input');
  greetInput.addEventListener('input', () => cfg.onGreeting(greetInput.value.trim()));
  greetInput.placeholder = state.greeting;

  const subInput = $('sub-input');
  subInput.addEventListener('input', () => {
    const v = subInput.value;              // 允许留空
    const sub = $('greet-sub');
    sub.textContent = v;
    sub.style.display = v.trim() ? '' : 'none';
  });

  // ---- 面板收起 ----
  const panel = $('panel');
  $('btn-collapse').addEventListener('click', () => panel.classList.toggle('open'));

  // ---- 爆炸按钮 ----
  $('explode').addEventListener('click', () => cfg.onExplode());

  // ---- 手势 HUD ----
  const hud = $('hud');
  let lastIcon = '', lastLabel = '';
  function updateGestureHUD(g) {
    $('gesture-icon').textContent = g.icon;
    if (g.label !== lastLabel) { $('gesture-label').textContent = g.label; lastLabel = g.label; }
    const metrics = $('hud-metrics');
    if (metrics) {
      const pr = g.pinchRaw || 0;
      const sc = g.straightCount || 0;
      metrics.textContent = `捏合 ${pr.toFixed(2)} · 三指 ${sc}/3`;
      metrics.classList.toggle('ok', g.ok === 1);
    }
    $('bar-open').style.width = Math.round(g.open * 100) + '%';
    $('bar-pinch').style.width = Math.round(g.pinch * 100) + '%';
    $('bar-fist').style.width = Math.round(g.fist * 100) + '%';
    document.body.dataset.gesture = g.icon;
  }
  let camTracking = false;
  let camVisible = true;
  function applyHudVisibility() {
    const show = camTracking && camVisible;
    hud.classList.toggle('hidden', !show);
    document.body.classList.toggle('has-hud', show);
    const btn = $('btn-cam');
    if (btn) btn.textContent = '📷 摄像头小窗：' + (camVisible ? '显示' : '隐藏');
  }
  function setHandOn(on) {
    camTracking = !!on;
    applyHudVisibility();
    $('btn-hand').classList.toggle('on', on);
    $('btn-hand').textContent = on ? '✋ 关闭手势' : '✋ 开启手势操控';
  }
  function setCamVisible(v) {
    camVisible = !!v;
    applyHudVisibility();
    return camVisible;
  }
  function camVisibleState() { return camVisible; }
  function setBeautyLabel(on) {
    const b = $('btn-beauty');
    if (b) {
      b.textContent = '✨ 美颜：' + (on ? '开' : '关');
      b.classList.toggle('on', !!on);
    }
  }
  function setIntroLabel(on) {
    const b = $('btn-intro');
    if (b) {
      b.textContent = '✨ 开场动画：' + (on ? '开' : '关');
      b.classList.toggle('on', !!on);
    }
  }

  // ---- 代码风格 HUD ----
  let hudAcc = 0;
  function tick(elapsed, fps, st, expand) {
    hudAcc += 1;
    if (hudAcc % 6 !== 0) return;   // 约 10fps 刷新
    const code = $('code-hud');
    if (code) {
      const t = cfg.themes.find((x) => x.id === st.themeId);
      code.innerHTML =
        `<i>// merry-christmas.ts</i><br>` +
        `theme   = <b>"${t ? t.id : '-'}"</b><br>` +
        `density = <b>${st.density}</b><br>` +
        `turns   = <b>${st.turns.toFixed(1)}</b><br>` +
        `expand  = <b>${expand.toFixed(2)}</b><br>` +
        `bloom   = <b>${st.bloom.toFixed(2)}</b><br>` +
        `fps     = <b>${fps}</b>`;
    }
  }

  function setFormation(index) {
    const box = $('form-mode');
    if (box) {
      box.querySelectorAll('[data-form]').forEach((x) => {
        x.classList.toggle('on', parseInt(x.dataset.form, 10) === index);
      });
    }
  }

  function syncFromState() {
    Object.entries(handlers).forEach(([key, h]) => {
      const map = {
        density: state.density, turns: state.turns, size: state.sizeScale,
        bloom: Math.round(state.bloom * 100) / 100, hue: state.hue,
        dust: state.dust, spin: state.spin, sens: state.sens, morph: state.morphK,
      };
      h.input.value = map[key];
      h.label.textContent = h.fmt(parseFloat(map[key]));
    });
    $('photo-count').textContent = `${0}/9`;
  }

  function setPhotoCount(n) {
    $('photo-count').textContent = `${n}/9`;
  }

  function setGreeting(text) {
    state.greeting = text || 'Merry Christmas';
    $('greet-main').textContent = state.greeting;
    $('greet-input').value = state.greeting === 'Merry Christmas' ? '' : state.greeting;
  }

  function reveal() {
    document.body.classList.add('ready');
  }

  function toastMsg(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastMsg._t);
    toastMsg._t = setTimeout(() => el.classList.remove('show'), 2000);
  }

  return { tick, updateGestureHUD, setHandOn, setCamVisible, camVisibleState, setBeautyLabel, setIntroLabel, syncFromState, setPhotoCount, setGreeting, reveal, toastMsg, setFormation, refreshTray };
}
