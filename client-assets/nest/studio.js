function openStudio(config, send) {
  const $ = (id) => document.getElementById(id);
  const actor = $('character');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  document.body.className = 'studio';
  document.body.innerHTML = `<div class="bar"><div id="stats">正在同步小窝…</div><div id="roleRail" class="roleList" role="group" aria-label="快捷换角色" hidden></div><div id="tools"></div></div>
  <section id="port"><div id="floor">${backdrop()}<div id="pieces"></div>
    <div id="pet"><div id="held"></div><div id="blanket"></div></div>
    <div id="says" hidden></div></div><div id="toast" hidden role="status"></div></section>
  <div id="studioState" role="status"></div>
  <div class="tray"><div id="palette" class="strip" hidden></div><div id="actions" class="strip"></div></div>
  <div id="modal" hidden><div role="dialog" aria-modal="true"><p id="question"></p><div id="answers"></div></div></div>`;
  const floor = $('floor'),
    pet = $('pet'),
    pieces = $('pieces'),
    actions = $('actions'),
    palette = $('palette');
  pet.prepend(actor);
  // The studio uses intact, fully dressed frames for every pose.
  actor.querySelectorAll('.leg,.tail').forEach((part) => part.remove());
  actor.setAttribute('aria-label', '摸摸头');
  // A single drawing surface avoids showing the previous pose while changing sheets.
  const body = document.createElement('canvas');
  body.className = 'sprite body';
  body.width = body.height = 400;
  actor.querySelector('.body').replaceWith(body);
  const ink = body.getContext('2d');
  const sheets = {};
  for (const [name, data] of Object.entries({
    side0: '@SIDE0@', side1: '@SIDE1@', side2: '@SIDE2@', front: '@FRONT@', back: '@BACK@', bring: '@BRING@',
    serve: '@SERVE@', quiet: '@QUIET@', reach: '@REACH@', lap: '@LAP@',
  })) {
    const img = sheets[name] = new Image();
    img.onload = () => {
      if (state && actor.dataset.sheet === name) {
        lastArt = '';
        display();
      }
    };
    img.src = 'data:image/webp;base64,' + data;
  }
  function drawPose(clip, row) {
    ink.clearRect(0, 0, body.width, body.height);
    if (!clip) return;
    const { sheet, col } = clip;
    const img = sheets[sheet];
    if (!img.naturalWidth) return;
    const [left, top, right, bottom, pivot, sole, scale] = frameRect(sheet, row, col);
    ink.drawImage(img, left, top, right - left, bottom - top,
      200 - (pivot - left) * scale, 389 - (sole - top) * scale, (right - left) * scale, (bottom - top) * scale);
  }
  const uuid = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, '0')).join('');
  const session = uuid();
  let state,
    theme = config.pack,
    pack,
    draft,
    selected,
    drag,
    offset = 0,
    alertTimer,
    shown = '';
  let picks = {},
    revision,
    painted = '',
    lastArt = '',
    lastControls = '',
    stamp = 0;
  const queue = [];
  function toast(message) {
    clearTimeout(alertTimer);
    $('toast').hidden = false;
    $('toast').textContent = message;
    alertTimer = setTimeout(() => ($('toast').hidden = true), 4000);
  }
  function button(container, label, call, className = '') {
    const el = document.createElement('button');
    el.textContent = label;
    el.className = className;
    el.onclick = (event) => {
      if (draft && queue.some((job) => job.op === 'save' || job.op === 'cancel')) return;
      call(event);
    };
    container.append(el);
    return el;
  }
  function ask(title, choices) {
    $('question').textContent = title;
    $('answers').replaceChildren();
    $('modal').hidden = false;
    for (const [label, call] of choices)
      button($('answers'), label, () => {
        $('modal').hidden = true;
        call?.();
      });
  }
  function request(op, fields = {}) {
    if (op === 'sync' && queue.length) return;
    if (queue.length > 5) return;
    queue.push({ type: 'studio', session, id: uuid(), op, ...fields });
    if (queue.length === 1) dispatch();
  }
  let timeout;
  function dispatch() {
    clearTimeout(timeout);
    if (!queue.length) return;
    const job = queue[0];
    send({ ...job, editing: !!draft });
    timeout = setTimeout(() => receive({ id: job.id, error: '连接超时，正在重新同步' }), 12000);
  }
  const editor = createWorkshop({
    send, types, scope: config.storageKey, notify: toast, getTheme: () => theme, canEdit: () => state?.owner && !draft,
    update: (value,quick=false) => {
      if (value !== undefined) {
        // Match the server's wardrobe reset immediately, before the next room heartbeat.
        if (roleId(theme)!==roleId(value)) state.life.outfit=0;
        theme = value;
        if (!quick) toast(value ? '已同步素材，其他设备重新打开小窝即可看到' : '已恢复默认外观');
      }
      lastArt = painted = lastControls = '';
      display();
    },
  });
  function receive(data) {
    if (data.type === 'openPacks') return editor.open();
    if (data.type === 'themeResult') return editor.finish(data);
    if (data.type === 'pack') {
      theme = data.pack;
      editor.refreshRoles(true);
      lastArt = painted = '';
      display();
      return;
    }
    if (!queue.length || data.id !== queue[0].id) return;
    const job = queue.shift();
    if (job.handed) {
      if (data.life?.task?.handed && handoff) handoff.reach = data.life.task.reach;
      else handoff = null;
      painted = '';
      if (!data.life && state) display();
    }
    if (data.error || !data.life) toast(data.error || '连接失败，请稍后重试');
    if (data.life) {
      state = data;
      offset = data.now - performance.now();
      if (job.op === 'begin' && data.editing) {
        draft = structuredClone(data.layout);
        selected = null;
        revision = data.revision;
        picks = {};
      }
      if (draft && !data.editing) {
        draft = null;
        drag = null;
        selected = null;
        $('modal').hidden = true;
        if (job.op === 'save') toast('布置已保存');
        else if (job.op !== 'cancel') toast('连接中断，装修已结束，已恢复保存的布局');
      }
      if (data.conflicts?.length) {
        const c = data.conflicts[0];
        if (revision !== data.revision) picks = {};
        revision = data.revision;
        const describe = (f) =>
          f
            ? types[f.kind][2] +
              ' · ' +
              ['湖蓝', '胡桃', '丁香', '薄荷', '杏黄', '珊瑚'][f.color] +
              ' · 款式' +
              (f.style + 1) +
              ' · ' +
              Math.round(f.s * 100) +
              '% · ' +
              f.r * 90 +
              '° · (' +
              Math.round(f.x) +
              ', ' +
              Math.round(f.y) +
              ')'
            : '收起';
        ask('另一台设备也修改了这件家具，保留哪一项？', [
          [
            '本机 ' + describe(c.mine),
            () => {
              picks[c.id] = 'mine';
              save();
            },
          ],
          [
            '已保存 ' + describe(c.saved),
            () => {
              picks[c.id] = 'saved';
              save();
            },
          ],
          ['继续编辑'],
        ]);
      }
      if (data.feedback) toast(data.feedback);
      if (data.thinking && job.op === 'act') setTimeout(() => request('sync'), 850);
      if (job.op !== 'sync') lastControls = '';
      refreshControls();
      display();
    }
    dispatch();
  }
  function save() {
    if (!draft || queue.some((q) => q.op === 'save')) return;
    if (!validLayout(draft)) return toast('家具重叠、超出桌面或没有落脚处，请调整后再保存');
    request('save', { layout: structuredClone(draft), revision, picks: { ...picks } });
  }
  function act(action, target = '', choice = 0) {
    if (!state || draft || state.paused) return;
    request('act', { action, target, choice, speak: action === 'poke' && state.owner });
  }
  function use(f) {
    if (!state.owner || state.paused) return;
    if (f.kind === 'wardrobe') {
      const names = [...(theme?.actions ? ['原装'] : outfits), ...(theme?.outfits || []).map(o=>o.name)];
      if (names.length === 1) return toast('还没有配套服装，请在素材工坊里添加');
      ask('去衣柜换一套衣服', names.map((label, i) => [label, () => act('dress', f.id, i)]).concat([['取消']]));
    } else act(types[f.kind][3], f.id);
  }
  const current = () => get(draft, selected);
  function refreshControls() {
    const sig = [!!draft, selected, state.paused, state.owner, JSON.stringify(draft && current())].join();
    if (sig === lastControls) return;
    lastControls = sig;
    editor.refreshRoles();
    $('tools').replaceChildren();
    actions.replaceChildren();
    palette.replaceChildren();
    palette.hidden = !draft;
    document.body.classList.toggle('editing', !!draft);
    document.body.classList.toggle('frozen', state.paused && !draft);
    if (!draft) {
      if (state.owner) {
        button($('tools'), '素材工坊', editor.open);
        button($('tools'), '装修', () => request('begin'), 'accent');
      }
      if (state.paused) return;
      if (state.owner) {
        for (const [label, key] of [
          ['起身', 'stand'],
          ['坐下', 'sit'],
          ['小睡', 'sleep'],
          ['吃饭', 'eat'],
          ['添饭', 'refill'],
        ])
          button(actions, label, () => act(key));
        button(actions, '摸头', () => act('poke'), 'accent').title = '按角色设定生成回复，会计入鲸鲸花费';
        button(actions, '更多', () =>
          ask(
            '想让角色做什么？',
            state.layout
              .filter((f) => !['bed', 'chair', 'bowl'].includes(f.kind))
              .map((f) => [types[f.kind][2] + ' · ' + labels[types[f.kind][3]], () => use(f)])
              .concat([['取消']]),
          ),
        );
      } else {
        for (const [label, key] of [
          ['摸头', 'poke'],
          ['投喂', 'feed'],
          ['陪玩', 'fun'],
        ])
          button(actions, label, () => act(key), 'accent');
      }
      return;
    }
    button($('tools'), '取消', () => request('cancel'));
    button($('tools'), '保存', save, 'accent');
    for (const [kind, type] of Object.entries(types)) button(palette, '＋' + type[2], () => add(kind));
    const f = current();
    if (!f) {
      actions.textContent = '拖动家具调整位置，点击选中后可换色或转向';
      return;
    }
    for (let i = 0; i < palettes.length; i++) {
      const b = button(actions, '', () => edit((x) => (x.color = i)), 'chip' + (i === f.color ? ' chosen' : ''));
      b.style.background = palettes[i][0];
      b.setAttribute('aria-label', ['湖蓝', '胡桃', '丁香', '薄荷', '杏黄', '珊瑚'][i]);
    }
    button(actions, '转向', () => edit((x) => (x.r = (x.r + 1) % 4)));
    button(actions, '缩小', () => scale(-0.1));
    button(actions, '放大', () => scale(0.1));
    button(actions, '换款', () => edit((x) => (x.style = 1 - x.style)));
    button(actions, '收起', () => {
      draft = draft.filter((v) => v !== f && v.parent !== f.id);
      select(null);
    });
  }
  function scale(delta) {
    edit((f) => {
      f.s = clamp(Math.round((f.s + delta) * 10) / 10, 0.7, 1.5);
    });
  }
  function edit(fn) {
    const f = current();
    if (!f) return;
    const before = { ...f };
    fn(f);
    fit(f, get(draft, f.parent));
    if (f.kind === 'table' && f.s < before.s) {
      // Push items just inside the new edge without resizing them or stacking two together.
      const items = draft.filter((v) => v.parent === f.id).map((v) => fit({ ...v }, f));
      if (validLayout([f, ...items])) {
        for (const item of items) Object.assign(get(draft, item.id), item);
      } else {
        Object.assign(f, before);
        toast('桌面放不下了，请先把边缘的小物往里挪');
      }
    }
    select(f.id);
  }
  function select(id) {
    selected = id;
    picks = {};
    painted = lastControls = '';
    refreshControls();
    display();
  }
  function add(kind) {
    const f = { kind, id: uuid(), x: 450, y: 330, r: 0, s: 1, color: 0, style: 0, parent: '' };
    const tables = props.includes(kind)
      ? draft
          .filter((v) => v.kind === 'table')
          .sort((a, b) => Number(b.id === selected) - Number(a.id === selected))
      : [];
    for (const t of [...tables, null]) {
      f.parent = t?.id || '';
      const [w, h] = size(f);
      const start = t ? [-112 * t.s + w / 2, -50 * t.s + h / 2] : [w / 2 + 4, 160 + h / 2];
      const end = t ? [112 * t.s - w / 2, 50 * t.s - h / 2] : [900 - w / 2, 590 - h / 2];
      if (draft.length >= 56) break;
      for (let y = start[1]; y <= end[1]; y += 15)
        for (let x = start[0]; x <= end[0]; x += 15) {
          Object.assign(f, { x, y });
          if (validLayout([...draft, f])) {
            draft.push(f);
            select(f.id);
            return;
          }
        }
    }
    toast('没有空位了，试试先挪开几件家具');
  }
  function coords(e) {
    const rect = floor.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) * 900) / rect.width, y: ((e.clientY - rect.top) * 600) / rect.height };
  }
  floor.onpointerdown = (e) => {
    if (!draft || drag || !e.isPrimary || queue.some((j) => j.op === 'save')) return;
    const f = get(draft, e.target.closest('[data-key]')?.dataset.key);
    if (!f) return select(null);
    select(f.id);
    const p = coords(e),
      o = visual(draft, f);
    drag = { pointer: e.pointerId, dx: p.x - o.x, dy: p.y - o.y, r: o.r, before: { ...f } };
    floor.setPointerCapture(e.pointerId);
  };
  floor.onpointermove = (e) => {
    if (!draft || !drag || drag.pointer !== e.pointerId) return;
    const f = current(),
      p = coords(e);
    if (!f) return;
    p.x = Math.round(p.x - drag.dx);
    p.y = Math.round(p.y - drag.dy);
    const table =
      props.includes(f.kind) &&
      draft.find((t) => {
        if (t.kind !== 'table') return false;
        const q = rotate(p.x - t.x, p.y - t.y, -t.r);
        const surface=tableTop(t);
        return Math.abs(q.x-surface.x) <= 112.5*t.s && Math.abs(q.y-surface.y) <= 50*t.s;
      });
    if (table) {
      const q = rotate(p.x - table.x, p.y - table.y, -table.r);
      const surface=tableTop(table);
      Object.assign(f, { x:q.x-surface.x, y:q.y-surface.y, r: (drag.r + 4 - table.r) % 4, parent: table.id });
    } else Object.assign(f, { ...p, r: drag.r, parent: '' });
    fit(f, table);
    painted = '';
    display();
  };
  function endDrag(e) {
    if (!drag || drag.pointer !== e.pointerId) return;
    if (e.type === 'pointercancel') Object.assign(current(), drag.before);
    drag = null;
    lastControls = '';
    refreshControls();
    display();
  }
  floor.onpointerup = floor.onpointercancel = floor.onlostpointercapture = endDrag;
  // Keep the released bowl under the pointer until the server acknowledges the handoff.
  let dish, handoff;
  floor.addEventListener('pointerdown', (e) => {
    if (!state?.owner || draft || state.paused || !e.isPrimary) return;
    const el = e.target.closest('[data-kind="bowl"]');
    if (!el) return;
    dish = { el, id: el.dataset.key, pointer: e.pointerId, x: e.clientX, y: e.clientY };
  });
  floor.addEventListener('pointermove', (e) => {
    if (dish?.pointer !== e.pointerId) return;
    const dx = e.clientX - dish.x,
      dy = e.clientY - dish.y;
    if (!dish.moved && Math.hypot(dx, dy) < 6) return;
    if (!dish.moved) floor.setPointerCapture(e.pointerId);
    dish.moved = true;
    dish.el.style.translate = dx + 'px ' + dy + 'px';
    dish.el.style.zIndex = '950';
  });
  function dropMeal(e) {
    if (dish?.pointer !== e.pointerId) return;
    const meal = dish;
    dish = null;
    if (!meal.moved) return;
    const r = pet.getBoundingClientRect();
    if (
      e.type === 'pointerup' &&
      e.clientX >= r.left &&
      e.clientX <= r.right &&
      e.clientY >= r.top &&
      e.clientY <= r.bottom
    ) {
      const rect = meal.el.getBoundingClientRect();
      handoff = coords({ clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 });
      request('act', { action: 'eat', target: meal.id, handed: true });
    } else {
      painted = '';
      display();
    }
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) floor.addEventListener(name, dropMeal);
  actor.onclick = () => act('poke');
  function tableTop(table,room=theme) {
    const skin=room?.skins?.table;
    return {x:(skin?.anchorX||0)*2.25*table.s,y:((skin?.anchorY||0)-36)*table.s};
  }
  function visual(layout, f, room=theme) {
    const p = world(layout, f);
    if (f.parent) {
      const t = get(layout, f.parent),
        surface = tableTop(t,room), lift = rotate(surface.x,surface.y,t.r);
      p.x += lift.x;
      p.y += lift.y;
    }
    return p;
  }
  function carrying(a, t) {
    return a?.action === 'eat' && !a.done && (a.returning ? t < a.reach : a.pickup != null && t >= a.pickup);
  }
  function draw(layout, l, t, room) {
    const a = l.task;
    const transfer = bowlTransfer(a, t);
    const hasArt = !pack || pack.actions?.[a?.action] || (a?.action==='eat' &&
      (a.done && a.seat && pack.actions.sitEat || carrying(a,t) && pack.actions.carry || transfer && pack.actions.reach));
    const held = !!(hasArt && (carrying(a, t) || transfer?.col ||
      (a?.done && ['eat', 'drink', 'read'].includes(a.action))));
    const key = [state.revision, selected, l.food, l.lamps.join(), a?.id, a?.done, held, !!transfer, !!draft].join();
    if (key === painted) return;
    painted = key;
    pieces.replaceChildren();
    floor.querySelector('.ocean').style.display = room?.background ? 'none' : 'block';
    floor.style.backgroundImage = room?.background ? 'url("' + room.background + '")' : '';
    for (const item of room?.furniture || []) {
      const img = new Image();
      img.src = item.image;
      img.className = 'pack-furniture';
      img.style.cssText = `left:${item.x}%;top:${item.y}%;width:${item.width}%`;
      pieces.append(img);
    }
    for (const f of layout) {
      const p = visual(layout, f, room),
        t = get(layout, f.parent);
      if (!draft && held && a.id === f.id) continue;
      const el = button(
        pieces,
        '',
        () => {
          if (!draft) use(f);
        },
        'item',
      );
      const on = l.lamps.includes(f.id);
      el.setAttribute('aria-label', types[f.kind][2]);
      el.dataset.key = f.id;
      if (selected === f.id) el.classList.add('selected');
      el.dataset.kind = f.kind;
      el.title = types[f.kind][2] + (draft ? '' : ' · ' + labels[types[f.kind][3]]);
      if (on) el.classList.add('lit');
      if (a?.done && a.id === f.id) el.classList.add('active');
      const [w, h] = types[f.kind],
        z = f.kind === 'rug' ? 1 : t ? t.y + 2 : f.y;
      el.style.cssText = `left:${p.x / 9}%;top:${p.y / 6}%;width:${(w * f.s) / 9}%;height:${(h * f.s) / 6}%;transform:translate(-50%,-50%) rotate(${p.r * 90}deg);z-index:${Math.round(z)}`;
      const skin = room?.skins?.[f.kind];
      if (skin) {
        const img = new Image();
        img.src = skin.image;
        img.alt = '';
        img.className = 'nest-skin';
        img.style.cssText = 'width:'+skin.scale+'%;left:'+(50+skin.x)+'%;top:'+(50+skin.y)+'%';
        el.append(img);
      } else if (room?.table && f.kind === 'table') {
        el.style.background = 'url("' + room.table + '") center/contain no-repeat';
      } else el.innerHTML = furniture(f, on, l.food);
    }
  }

  function sprite(outfit, frame, seated) {
    // Each cell is a complete character, including the utensils in her hands.
    const eating = frame.startsWith('eat-');
    if (frame === 'water' || (eating && !seated)) {
      const col = frame === 'water' ? 2 : frame === 'eat-hold' ? 0 : 1;
      return ['actions', outfit * 3 + col];
    }
    if (!outfit) return ['daily', -1];
    const cells = { stand: 0, blink: 1, happy: 2, shy: 3, sleep: 4, sit: 5, 'eat-hold': 6, 'eat-lift': 7 };
    return [outfit === 1 ? 'moon' : 'sea', cells[frame] ?? 0];
  }
  function waterStream(f, x, y, skin, frame, width) {
    const side = f.x < x ? -1 : 1;
    const spout = frame ? 68 + side * (50 - (frame.spoutX ?? 6) - (frame.x || 0))*1.36 : 68+side*63;
    const top = frame ? ((frame.spoutY ?? 57) + (frame.y||0))*1.45 : 79;
    const soil = rotate((skin?.anchorX||0)*0.6*f.s, (-16+(skin?.anchorY||0)*0.48)*f.s, f.r);
    const endX = 68 + (f.x + soil.x - x)*136/width;
    const endY = 145 + (f.y + soil.y - y)*136/width;
    const jet = 'M' + spout + ' ' + top + ' Q' + (spout + side * 16) + ' ' + (top - 6) + ' ' + endX + ' ' + endY;
    return `<svg viewBox="0 0 136 145" fill="none" stroke-linecap="round">
      <path d="${jet}" stroke="#268fce" stroke-width="4" opacity=".8"/>
      <path class="drops" d="${jet}" stroke="#e4ffff" stroke-width="2.4" stroke-dasharray="4 7"/>
      <path d="M${endX - 4} ${endY}l-5 -5m13 5 5 -5" stroke="#8fe9ff" stroke-width="3"/></svg>`;
  }
  function paint(l, layout, t, room, previewAction, previewFrame) {
    const a = l.task,
      f = a && get(layout, a.id),
      gait = stride(a, t),
      p = gait || point(l, t);
    const arrived = a?.done && f;
    const action = arrived ? a.action : '';
    const stretch = !a && l.stretch && t - l.stretch < 2000;
    const reaction = l.reaction && t - l.reaction.at < 2600 && !state.paused ? l.reaction.action : '';
    const seated = action === 'sit' || (action === 'eat' && !!a.seat);
    const carry = carrying(a, t);
    const motion = gait && !reducedMotion.matches ? gait : null;
    const step = motion && !pack ? walkFrame(motion, carry, l.outfit) : null;
    const handling = action === 'read' || action === 'drink';
    let clip = step;
    const transfer = bowlTransfer(a, t);
    const lap = action === 'write' || action === 'play';
    let reachX = 0, reachY = 0;
    if (transfer && !pack) {
      const origin = visual(layout, f, room);
      const side = !a.handed && origin.x < p.x ? -1 : 1;
      clip = { sheet: 'reach', col: transfer.col, flip: side < 0 };
      // Move to the bowl before taking its weight. On return walk the same short arc backwards.
      const u = clamp((transfer.u - 0.05) / 0.36, 0, 1);
      const k = u * u * (3 - 2 * u);
      const contact = k * (1 - clamp((transfer.u - 0.41) / 0.42, 0, 1));
      if (!a.handed) {
        reachX = clamp(origin.x - p.x - side * 50, -24, 24) * contact;
        reachY = clamp(origin.y - p.y + 64, -35, 6) * contact;
      }
      // Bring the actual table item to the palms. Once grasped, only the whole
      // character frame contains the bowl. The same path is reversed on return.
      if (!draft && transfer.col === 0) {
        const el = pieces.querySelector('[data-key="' + a.id + '"]');
        if (el) {
          const start = a.handed && handoff?.reach === a.reach ? handoff : origin;
          el.style.left = (start.x + (p.x + side * 50 - start.x) * k + reachX) / 9 + '%';
          el.style.top = (start.y + (p.y - 64 - start.y) * k + reachY) / 6 + '%';
          el.style.translate = '';
          el.style.transform = `translate(-50%,-50%) rotate(${origin.r * 90 * (1-k)}deg) scale(${1 + (0.62 / f.s - 1) * k})`;
          el.style.zIndex = k < 0.6 && !a.handed ? '799' : '850';
          el.style.pointerEvents = 'none';
        }
      }
    } else if (lap && !pack) {
      const elapsed = t - a.arrive;
      const writing = action === 'write';
      const next = !reducedMotion.matches && (writing
        ? elapsed % 3600 < 2660 && elapsed % 760 > 380
        : elapsed % 3800 > 2150);
      clip = { sheet: 'lap', col: (writing ? 0 : 2) + Number(next) };
    } else if (handling && !pack) {
      const elapsed = t - a.arrive;
      const sip = reducedMotion.matches || (elapsed >= 650 && elapsed < 3100);
      const turnPage = !reducedMotion.matches && elapsed % 5400 > 4550;
      clip = { sheet: 'quiet', col: action === 'drink' ? (sip ? 1 : 0) : (turnPage ? 3 : 2) };
    }
    const pose =
      gait
        ? 'walk'
        : action === 'sleep'
          ? 'sleep'
          : seated || lap
            ? 'sit'
            : 'stand';
    let frame = pose === 'walk' ? 'stand' : pose;
    if (transfer) frame = transfer.col ? 'eat-hold' : 'stand';
    else if (handling) frame = action;
    else if (step) frame = 'step-' + step.col;
    else if (stretch) frame = 'happy';
    else if (action === 'water') frame = 'water';
    else if (carry) frame = 'eat-hold';
    else if (action === 'eat') {
      const lift = !reducedMotion.matches && Math.floor(t / 1050) % 2;
      frame = lift ? 'eat-lift' : 'eat-hold';
    }
    else if (reaction && pose === 'stand') frame = reaction === 'fun' ? 'shy' : 'happy';
    else if (frame === 'stand' && t % 5200 < 180) frame = 'blink';
    const sleeping = pose === 'sleep';
    // A preview can move the support away from a frozen pose. Never leave a sleeper floating.
    const support = a?.seat && !transfer ? get(layout, a.seat) : f;
    const preview = draft && support && get(draft, support.id);
    pet.hidden = !!(draft && (sleeping || seated || action === 'water' || transfer || (a && !a.done && t >= a.edge)) &&
      (!preview || ['x', 'y', 'r', 's'].some((key) => preview[key] !== support[key])));
    const width = (sleeping ? Math.min(204, 210 * f.s) : 136) * ((pack?.size || 100) / 100);
    // In room coordinates p is the floor contact. Offset the opaque sole, not
    // the transparent rectangle, and place the hips over the actual chair pad.
    const cushion = seated && support ? rotate(0, -11 * support.s, support.r) : { x: 0, y: 0 };
    let padding = 4;
    if (seated && !pack) padding = [4, 17, 19][l.outfit];
    else if (!clip && !pack && l.outfit) padding = action === 'water' || action === 'eat' ? 5 : 6;
    const skin = support && room?.skins?.[support.kind];
    const contact = skin && (sleeping || seated || action==='play') ?
      rotate(skin.anchorX * types[support.kind][0] * support.s / 100,
        skin.anchorY * types[support.kind][1] * support.s / 100, support.r) : {x:0,y:0};
    const x = p.x + contact.x + reachX + cushion.x + (step ? motion.offset : 0);
    const y = p.y + contact.y + reachY + cushion.y + (sleeping ? width * 0.29 - 10 : padding + (seated ? 9 : 0));
    pet.style.setProperty('--ground', (padding - 4) * 100 / 145 + '%');
    pet.style.left = x / 9 + '%';
    pet.style.top = y / 6 + '%';
    pet.style.width = width / 9 + '%';
    pet.style.transform = sleeping ? 'translate(-50%,-100%) rotate(' + f.r * 90 + 'deg)' : 'translate(-50%,-100%)';
    pet.style.transformOrigin = sleeping ? '50% ' + (100 - 27) + '%' : '50% 100%';
    pet.style.zIndex = sleeping || seated || transfer || action === 'water' || (a && !a.done && t >= a.edge) || action === 'eat' ? 800 : Math.round(p.y + 1);
    const art = pack?.actions;
    const packAction = previewAction || (transfer && art?.reach ? 'reach' : carry && art?.carry ? 'carry'
      : seated && action==='eat' && art?.sitEat ? 'sitEat'
      : carry || frame.startsWith('eat') ? 'eat'
      : pose === 'walk' ? 'walk' : reaction==='poke' && art?.poke ? 'poke' : action && art?.[action] ? action : frame);
    const frames = art?.[packAction] || (pose==='sit' && art?.sit) || art?.stand;
    let idx = previewFrame ?? 0;
    if (previewFrame == null && frames?.length > 1 && (!reducedMotion.matches || editor.active)) {
      let ms = (motion ? motion.distance * 13 : t) % frames.reduce((n, v) => n + v.ms, 0);
      while (idx < frames.length - 1 && ms >= frames[idx].ms) ms -= frames[idx++].ms;
    }
    const look = [pose, packAction, frame, action, seated, l.outfit, idx, a?.id, !!pack, !!stretch, f?.color, clip?.sheet, clip?.col, clip?.flip, pack && gait?.direction,
      action === 'water' && [x, y, f.x, f.y, f.s, f.r]].join();
    if (look !== lastArt) {
      lastArt = look;
      pet.dataset.act = stretch ? 'stretch' : action;
      pet.classList.toggle('custom', !!pack);
      if (frames) pet.style.setProperty('--custom', 'url("' + frames[idx].image + '")');
      body.style.translate = frames ? (frames[idx].x || 0)+'% '+(frames[idx].y || 0)+'%' : '';
      actor.dataset.pose = pose;
      actor.dataset.frame = frame;
      const [sheet, cell] = clip ? [clip.sheet, -1] : sprite(l.outfit, frame, seated);
      actor.dataset.sheet = pack ? 'pack' : sheet;
      actor.toggleAttribute('data-clip', !!clip);
      drawPose(clip, l.outfit);
      body.style.backgroundPosition = pack || cell < 0 ? '' : (cell % 3) * 50 + '% ' + Math.floor(cell / 3) * 50 + '%';
      const flip = clip ? !!clip.flip : (pack && art?.walk && gait?.direction === 'left') || (action === 'water' && f.x > x);
      actor.dataset.facing = flip ? 'left' : 'right';
      $('held').innerHTML = action === 'water' && (!pack || art?.water) ?
        waterStream(f, x, y, skin, art?.water?.[idx], width) : '';
      $('blanket').innerHTML = sleeping && !pack && !room?.skins?.bed
        ? `<svg viewBox="0 0 100 70"><path d="M15 8Q69-5 92 28L94 59Q54 71 5 57Z" fill="${palettes[f.color][0]}" stroke="#62496b" stroke-width="2"/><path d="M17 9Q6 29 8 56" stroke="#fff1dc" fill="none" stroke-width="10"/><path d="M48 19l4 10 11 2-9 7 2 11-9-6-11 5 4-12-8-7 11-1Z" fill="#fff1c3"/></svg>`
        : '';
    }
    const speech = $('says');
    const words = editor.active ? '' : state.speech || (state.thinking ? '…' : '') || (state.owner && mealReminder(l, layout)) || l.note;
    speech.hidden = !words || state.paused;
    if (!speech.hidden) {
      if (speech.textContent !== words) speech.textContent = words;
      speech.style.left = clamp(p.x, 274, 626) / 9 + '%';
      const below = p.y - 146 < (speech.offsetHeight + 6) * 900 / floor.clientWidth;
      speech.classList.toggle('below', below);
      speech.style.top = (below ? p.y + 10 : p.y - 146) / 6 + '%';
    }
  }
  function display() {
    if (!state) return;
    const t = state.paused
      ? state.now
      : Math.max(state.now, Math.min(performance.now() + offset, state.now + 5500));
    const l = state.life;
    if (!state.paused) advance(l, state.layout, t, !!theme?.actions || l.outfit >= outfits.length);
    const demo = editor.active ? editor.preview(state.layout, t) : null;
    const room = demo ? demo.room : theme;
    const life = demo?.life || l;
    const layout = demo?.layout || state.layout;
    const extra = room?.outfits?.[life.outfit - (room.actions ? 1 : outfits.length)];
    pack = extra ? {actions:extra.actions,size:room.size} : room?.actions ? room : null;
    // Another device can change the wardrobe before this page has been reopened.
    const model = !pack && life.outfit >= outfits.length ? {...life,outfit:0} : life;
    draw(draft || layout, model, t, room);
    paint(model, layout, demo ? model.at : t, room, demo?.action, demo?.frame);
    if (demo) return;
    const a = l.task;
    const note = state.paused
      ? draft
        ? '装修中 · ' +
          (current() ? types[current().kind][2] + '  ' + Math.round(current().s * 100) + '%' : '选中家具可调整')
        : '主人正在装修小窝'
      : a
        ? a.done
          ? a.action === 'eat' ? (a.seat ? '坐在椅子上吃饭' : '站着吃饭') : '正在' + labels[a.action]
          : a.returning ? '把饭碗放回去'
          : bowlTransfer(a, t) ? (a.handed ? '接过饭碗' : '正在端起饭碗')
          : carrying(a, t) ? (a.seat ? '端着饭去椅子旁' : '端着饭回到原位')
          : t >= a.edge
            ? a.action === 'sleep'
              ? '正在上床'
              : '正在就位'
            : '去' + types[get(state.layout, a.id).kind][2] + '旁 · ' + labels[a.action]
        : l.note || '在小窝里休息';
    const info = [
      note,
      Math.round(l.mood),
      Math.round(100 - l.hunger),
      Math.round(100 - l.tired),
      l.food,
      l.outfit,
      !!pack,
    ].join();
    if (shown !== info) {
      shown = info;
      $('studioState').textContent = note;
      $('stats').innerHTML =
        `<span>心情 <b>${Math.round(l.mood)}</b></span><span>饱腹 <b>${Math.round(100 - l.hunger)}</b></span><span>精力 <b>${Math.round(100 - l.tired)}</b></span><span>存粮 <b>${l.food}/3</b></span>`;
    }
  }
  function frame(now) {
    if (!document.hidden && state && !state.paused &&
        (now - stamp > 32 || (state.life.task && !state.life.task.done))) {
      stamp = now;
      display();
    }
    requestAnimationFrame(frame);
  }
  const bridge = window.chrome?.webview;
  window.whaleNestReceive = receive;
  bridge?.addEventListener('message', (event) => receive(event.data));
  setInterval(() => {
    if (!document.hidden) request('sync');
  }, 2500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) request('sync');
  });
  request('sync');
  requestAnimationFrame(frame);
}
