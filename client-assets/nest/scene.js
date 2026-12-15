// Keep older community and personal servers on the original wire protocol.
const host = window.chrome?.webview;
function boot(config) {
  if(config.type!=='configuration') return;
  host?.removeEventListener('message',onConfig);
  if(config.studio) {
    openStudio(config,message=>{
      const raw=JSON.stringify(message);
      if(host) host.postMessage(raw); else window.WhaleNestHost?.emit(raw);
    });
  } else legacy(config);
}
function onConfig(event){boot(event.data);}
window.whaleNestReceive=boot;
host?.addEventListener('message',onConfig);
const ready=JSON.stringify({type:'ready'});
if(host) host.postMessage(ready); else window.WhaleNestHost?.emit(ready);

function legacy(config) {
  const character = document.querySelector('#character');
  const room = character.closest('.room');
  const figure = character.parentElement;
  const scene = room.parentElement;
  const bubble = document.querySelector('#bubble');
  const bubbleText = document.querySelector('#bubble-text');
  const sync = document.querySelector('#sync');
  const activity = document.querySelector('#activity');
  const pokeButton = document.querySelector('#poke');
  const tableBowl = document.querySelector('#table-bowl');
  const dragBowl = document.querySelector('#drag-bowl');
  const refillButton = document.querySelector('#refill');
  const poseButtons = [...document.querySelectorAll('footer [data-pose]')];
  const desktop = window.chrome?.webview;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const reactions = ['happy', 'shy', 'happy', 'sad'];
  const walkRoute = ['window', 'rug', 'lamp', 'rug', 'bed', 'rug'];
  const activities = {
    play: '鲸鲸在地毯上玩',
    watch: '鲸鲸在看舷窗外',
    read: '鲸鲸在灯下看书',
    nap: '鲸鲸在床上小睡',
  };
  const roomX = { bed: 25, rug: 50, window: 55, lamp: 79, table: 56 };
  const spriteTopOffset = { sit: 0.16, sad: 0.12, sleep: 0.39 };
  const heldMeal = [
    { frame: 'eat-hold', duration: 850 },
    { frame: 'eat-lift', duration: 950 },
    { frame: 'eat-hold', duration: 1500, chew: true },
  ];
  const spoonMeal = [
    { frame: 'eat-spoon', duration: 900 },
    { frame: 'eat-chew', duration: 1400, chew: true },
  ];
  const fullBowl = 3;
  let bowlStorageKey = 'whale-nest-rice-servings';
  let packActions, packTimer;
  const askingForRice = '碗里的饭吃完啦，可以再添一点吗？';
  let pose = 'stand';
  let place = 'rug';
  let idleTimer, bubbleTimer, frameTimer, responseTimer, moveTimer, tailTimer;
  let bubblePositionFrame;
  let foodBubble = false;
  let enterId;
  let lastPokeId;
  let reactionIndex = 0;
  let connected = false;
  let interacted = false;
  let nextStop = 0;
  let walksBeforeRest = 0;
  let lastRecordedWalk = -Infinity;
  let manualSleep = false;
  let qqBusy = false;
  let goingToBed = false;
  let servings = readServings();
  let hungryAt = performance.now() + 35000;
  let askAt = servings ? Infinity : performance.now() + 5000;
  let foodTimer, eatTimer, foodAction, beforeEating, drag;
  let holdNextMeal = true;

  function send(message) {
    const data = JSON.stringify(message);
    if (desktop) desktop.postMessage(data);
    else window.WhaleNestHost?.emit(data);
  }

  function report(action) {
    if (!connected || !['enter', 'poke', 'feed'].includes(action)) return;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    // The cloud's existing room locations cover the dining spot as part of the rug.
    send({ type: 'event', id, action, pose, place: place === 'table' ? 'rug' : place });
    return id;
  }

  function queueBubblePosition() {
    if (!bubble.hidden && bubblePositionFrame === undefined) {
      bubblePositionFrame = requestAnimationFrame(positionBubble);
    }
  }

  function positionBubble() {
    bubblePositionFrame = undefined;
    if (bubble.hidden) return;

    if (!bubble.hasAttribute('data-docked')) placeFloatingBubble();
    if (bubbleText.scrollHeight > bubbleText.clientHeight) bubbleText.tabIndex = 0;
    else bubbleText.removeAttribute('tabindex');
    if (!bubble.hasAttribute('data-docked') && room.hasAttribute('data-moving')) queueBubblePosition();
  }

  function placeFloatingBubble() {
    const viewport = scene.getBoundingClientRect();
    const actor = figure.getBoundingClientRect();
    const frame = character.dataset.frame;
    const actorLeft = actor.left - viewport.left;
    const actorRight = actor.right - viewport.left;
    const topOffset = spriteTopOffset[frame] ?? (pose === 'sit' ? spriteTopOffset.sit : 0);
    const actorTop = actor.top - viewport.top + actor.height * topOffset;
    const actorBottom = actor.bottom - viewport.top;
    const targetX = actorLeft + actor.width * (frame === 'sleep' ? 0.44 : 0.5);
    const targetY = (actorTop + actorBottom) / 2;
    const margin = 8;
    const gap = 12;
    const { width, height } = bubble.getBoundingClientRect();
    const rightLimit = viewport.width - width - margin;
    const bottomLimit = viewport.height - height - margin;
    const centeredLeft = Math.max(margin, Math.min(targetX - width / 2, rightLimit));
    const centeredTop = Math.max(margin, Math.min(targetY - height / 2, bottomLimit));
    const positions = [
      { left: centeredLeft, top: actorTop - height - gap, tail: 'down' },
      { left: centeredLeft, top: actorBottom + gap, tail: 'up' },
      { left: actorRight + gap, top: centeredTop, tail: 'left' },
      { left: actorLeft - width - gap, top: centeredTop, tail: 'right' },
    ];
    const position = positions.find(({ left, top }) =>
      left >= margin && left <= rightLimit && top >= margin && top <= bottomLimit);
    if (!position) {
      // Keep the reply below the scene until it closes so resizing the scene does not move it back.
      delete bubble.dataset.tail;
      bubble.dataset.docked = '';
      return;
    }

    const { left, top, tail } = position;
    bubble.style.top = top + 'px';
    bubble.style.left = left + 'px';
    bubble.style.setProperty('--tail-x', Math.max(13, Math.min(targetX - left, width - 13)) + 'px');
    bubble.style.setProperty('--tail-y', Math.max(13, Math.min(targetY - top, height - 13)) + 'px');
    bubble.dataset.tail = tail;
  }

  function showBubble(text, duration, isFood = false) {
    clearTimeout(bubbleTimer);
    foodBubble = isFood;
    delete bubble.dataset.docked;
    delete bubble.dataset.tail;
    bubbleText.textContent = text;
    bubbleText.scrollTop = 0;
    bubble.hidden = false;
    queueBubblePosition();
    bubbleTimer = setTimeout(() => {
      bubble.hidden = true;
      scheduleFood();
    }, duration);
  }

  function receive(data) {
    if (data.type === 'pack') { applyPack(data.pack); return; }
    if (data.type === 'configuration') {
      if (typeof data.storageKey === 'string') {
        bowlStorageKey = `whale-nest-rice-servings:${data.storageKey}`;
        setServings(readServings());
      }
      applyPack(data.pack);
      if (data.memory === true && !connected) {
        connected = true;
        enterId = report('enter');
      }
      return;
    }
    if (data.type === 'presence' && typeof data.qqBusy === 'boolean') {
      if (qqBusy === data.qqBusy) return;
      qqBusy = data.qqBusy;
      if (qqBusy && foodAction === 'walking') stopFoodAction();
      if (qqBusy && (pose === 'sleep' || goingToBed)) {
        stopMoving();
        manualSleep = false;
        setPose('stand');
        activity.hidden = true;
      }
      scheduleIdle();
      return;
    }
    if (!connected || typeof data.id !== 'string') return;
    if (data.id === enterId && !interacted) {
      if (data.status === 'failed') setStatus('小窝暂时连不上');
      const latest = data.activity;
      if (latest && Object.hasOwn(activities, latest.action)
          && Object.hasOwn(roomX, latest.place) && !(qqBusy && latest.action === 'nap')) {
        setPlace(latest.place);
        choosePose(latest.pose);
        activity.textContent = activities[latest.action];
        activity.hidden = false;
      }
    }
    if (data.id !== lastPokeId || data.status === 'pending') return;
    finishPoke();
    if (data.status === 'done' && typeof data.reply === 'string' && data.reply.trim()) {
      setStatus('');
      showBubble(data.reply.trim().slice(0, 170), 8000);
    } else {
      setStatus(data.status === 'busy' ? '鲸鲸正在忙，稍后再戳一下' : '这次暂时没收到回复，可以再试一次');
    }
    scheduleIdle();
  }

  function packImage(value) {
    return typeof value === 'string' && value.length <= 1400000
      && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(value) ? value : '';
  }

  function applyPack(pack) {
    packActions = pack?.version === 1 && packImage(pack.background) && pack.actions?.stand ? pack.actions : null;
    room.toggleAttribute('data-pack', Boolean(packActions));
    room.querySelectorAll('.pack-furniture').forEach(item => item.remove());
    scene.style.removeProperty('--pack-background');
    room.removeAttribute('data-pack-table');
    room.style.removeProperty('--pack-table');
    if (packActions) {
      scene.style.setProperty('--pack-background', `url("${pack.background}")`);
      if (packImage(pack.table)) {
        room.style.setProperty('--pack-table', `url("${pack.table}")`);
        room.dataset.packTable = '';
      }
      for (const entry of Array.isArray(pack.furniture) ? pack.furniture.slice(0, 12) : []) {
        if (!entry || !packImage(entry.image) || !['x', 'y', 'width'].every(key =>
          typeof entry[key] === 'number' && entry[key] >= 0 && entry[key] <= 100)) continue;
        const item = new Image();
        item.alt = '';
        item.className = 'pack-furniture';
        item.src = entry.image;
        item.style.left = `${entry.x}%`;
        item.style.top = `${entry.y}%`;
        item.style.width = `${entry.width}%`;
        room.insertBefore(item, figure);
      }
    }
    paintPackAction();
  }

  function paintPackAction() {
    clearTimeout(packTimer);
    if (!packActions) return;
    const frame = character.dataset.frame;
    const action = frame.startsWith('eat-') ? 'eat' : pose === 'walk' && frame === 'stand' ? 'walk' : frame;
    const values = packActions[action] || packActions.stand;
    const frames = Array.isArray(values) ? values.slice(0, 8).filter(value => value && packImage(value.image)) : [];
    let index = 0;
    function paint() {
      const current = frames[index];
      if (!current) return;
      character.style.setProperty('--pack-frame', `url("${current.image}")`);
      index = (index + 1) % frames.length;
      if (frames.length > 1 && !reducedMotion.matches)
        packTimer = setTimeout(paint, Math.min(5000, Math.max(80, Number(current.ms) || 180)));
    }
    paint();
  }

  function setStatus(text) {
    sync.textContent = text;
    sync.hidden = !text;
  }

  function finishPoke() {
    clearTimeout(responseTimer);
    lastPokeId = undefined;
    pokeButton.disabled = false;
    character.removeAttribute('aria-busy');
  }

  function choosePose(next, action) {
    if (next === 'sleep' && qqBusy) return;
    if (action && action !== 'rest') interacted = true;
    manualSleep = action === 'sleep';
    stopFoodAction();
    stopMoving();
    walksBeforeRest = 0;
    clearTimeout(frameTimer);
    clearTimeout(tailTimer);
    delete character.dataset.tail;
    clearTimeout(bubbleTimer);
    clearTimeout(idleTimer);
    bubble.hidden = true;
    activity.hidden = true;
    const settle = () => {
      if (next === 'sleep') setPlace('bed');
      setPose(next);
      if (action) report(action);
      scheduleIdle();
    };
    if (next === 'sleep' && action && place !== 'bed' && !reducedMotion.matches && !document.hidden) {
      goingToBed = true;
      activity.textContent = '鲸鲸要去床上小睡';
      activity.hidden = false;
      moveTo('bed', () => {
        activity.hidden = true;
        settle();
      });
    } else {
      settle();
    }
  }

  function setPose(next) {
    pose = next;
    room.toggleAttribute('data-in-bed', pose === 'sleep');
    if (pose === 'sit' || pose === 'sleep') delete character.dataset.facing;
    character.dataset.pose = pose;
    character.dataset.frame = pose === 'walk' ? 'stand' : pose;
    for (const button of poseButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.pose === pose));
    }
    queueBubblePosition();
  }

  function setPlace(next) {
    place = next;
    room.dataset.place = place;
    queueBubblePosition();
  }

  function stopMoving() {
    clearTimeout(moveTimer);
    moveTimer = undefined;
    goingToBed = false;
    delete room.dataset.moving;
    if (pose === 'walk') setPose('stand');
  }

  function moveTo(next, arrived) {
    clearTimeout(foodTimer);
    clearTimeout(frameTimer);
    clearTimeout(tailTimer);
    delete character.dataset.tail;
    const duration = Math.min(2400, 1000 + Math.abs(roomX[next] - roomX[place]) * 30);
    character.dataset.facing = roomX[next] < roomX[place] ? 'left' : 'right';
    room.style.setProperty('--travel-time', duration + 'ms');
    room.dataset.moving = 'true';
    setPose('walk');
    setPlace(next);
    moveTimer = setTimeout(() => {
      stopMoving();
      arrived();
    }, duration);
  }

  function walk() {
    if (pose !== 'stand' || qqBusy || lastPokeId || document.hidden || reducedMotion.matches) return;
    let next;
    do {
      next = walkRoute[nextStop++ % walkRoute.length];
    } while (next === place);
    activity.textContent = '鲸鲸在窝里散步';
    activity.hidden = false;
    moveTo(next, () => {
      activity.hidden = true;
      scheduleIdle();
    });
    walksBeforeRest++;
    if (connected && performance.now() - lastRecordedWalk >= 60000) {
      report('stroll');
      lastRecordedWalk = performance.now();
    }
  }

  function scheduleIdle() {
    clearTimeout(idleTimer);
    scheduleFood();
    if (document.hidden || qqBusy || lastPokeId || pose === 'walk' || foodAction || drag) return;
    if (pose === 'stand') {
      idleTimer = !reducedMotion.matches && walksBeforeRest < 2
        ? setTimeout(walk, 8500)
        : setTimeout(() => choosePose('sit', 'rest'), 18000);
    }
    if (pose === 'sit') idleTimer = setTimeout(() => choosePose('sleep', 'rest'), 34000);
    if (pose === 'sleep' && !manualSleep && !reducedMotion.matches) {
      idleTimer = setTimeout(() => choosePose('stand'), 50000);
    }
  }

  function readServings() {
    try {
      const stored = localStorage.getItem(bowlStorageKey);
      if (stored !== null && /^[0-3]$/.test(stored)) return Number(stored);
    } catch { /* The bowl can still be used for this visit. */ }
    return fullBowl;
  }

  function renderBowl() {
    scene.dataset.servings = String(servings);
    tableBowl.setAttribute('aria-label', servings ? `饭碗，剩 ${servings} 口，可以拖动喂饭` : '饭碗，已空');
    tableBowl.setAttribute('aria-disabled', String(!servings || foodAction === 'eating'));
    refillButton.toggleAttribute('data-needed', servings === 0);
  }

  function setServings(amount) {
    servings = amount;
    try { localStorage.setItem(bowlStorageKey, String(servings)); }
    catch { /* The current visit still has the updated amount. */ }
    renderBowl();
  }

  function stopFoodAction() {
    if (!foodAction) return;
    if (foodAction === 'walking') {
      stopMoving();
      activity.hidden = true;
    }
    if (foodAction === 'eating') {
      clearTimeout(eatTimer);
      delete room.dataset.eating;
      delete room.dataset.bowlHeld;
      delete character.dataset.chewing;
      setPose(beforeEating);
    }
    foodAction = undefined;
    renderBowl();
  }

  function eat(hold) {
    if (hold === false) report('feed');
    interacted = true;
    manualSleep = false;
    stopFoodAction();
    stopMoving();
    clearTimeout(frameTimer);
    clearTimeout(tailTimer);
    delete character.dataset.tail;
    activity.hidden = true;
    beforeEating = pose === 'sit' ? 'sit' : 'stand';
    setPose('sit');
    room.dataset.eating = hold ? 'hold' : 'bite';
    foodAction = 'eating';
    setServings(servings - 1);
    hungryAt = performance.now() + 48000;
    askAt = servings ? Infinity : performance.now() + 3200;
    const frames = hold ? heldMeal : spoonMeal;
    function showMealFrame(index) {
      const step = frames[index];
      if (!step) {
        stopFoodAction();
        scheduleIdle();
        return;
      }
      character.dataset.frame = step.frame;
      room.toggleAttribute('data-bowl-held', step.frame !== 'eat-chew');
      character.toggleAttribute('data-chewing', !!step.chew);
      eatTimer = setTimeout(() => showMealFrame(index + 1), step.duration);
    }
    showMealFrame(0);
    scheduleIdle();
  }

  function goForFood(destination, label, arrive) {
    if (pose === 'sleep') setPose('stand');
    if (place === destination || reducedMotion.matches) {
      setPlace(destination);
      arrive();
      return;
    }
    foodAction = 'walking';
    activity.textContent = label;
    activity.hidden = false;
    moveTo(destination, () => {
      foodAction = undefined;
      activity.hidden = true;
      arrive();
    });
    scheduleIdle();
  }

  function scheduleFood() {
    clearTimeout(foodTimer);
    if (document.hidden || qqBusy || lastPokeId || manualSleep || foodAction || drag || pose === 'walk'
        || (!bubble.hidden && !foodBubble)) return;
    const deadline = servings ? hungryAt : askAt;
    foodTimer = setTimeout(() => {
      if (servings) {
        goForFood('table', '鲸鲸去桌边吃饭', () => {
          eat(holdNextMeal);
          holdNextMeal = !holdNextMeal;
        });
      } else {
        goForFood('rug', '鲸鲸走过来了', () => {
          askAt = performance.now() + 55000;
          showBubble(askingForRice, 8000, true);
          scheduleIdle();
        });
      }
    }, Math.max(0, deadline - performance.now()));
  }

  function refill() {
    if (servings === fullBowl) return;
    interacted = true;
    if (servings === 0) {
      if (foodAction === 'walking') stopFoodAction();
      if (foodBubble && !bubble.hidden) {
        clearTimeout(bubbleTimer);
        bubble.hidden = true;
      }
      hungryAt = Math.max(hungryAt, performance.now() + 5000);
    }
    askAt = Infinity;
    setServings(fullBowl);
    scheduleIdle();
  }

  function canFeed() {
    return servings > 0 && foodAction !== 'eating';
  }

  function overWhale(event) {
    const actor = figure.getBoundingClientRect();
    const frame = character.dataset.frame;
    const inset = actor.width * (frame === 'sleep' || frame === 'sit' ? 0.06 : 0.16);
    return event.clientX >= actor.left + inset && event.clientX <= actor.right - inset
      && event.clientY >= actor.top + actor.height * (spriteTopOffset[frame] ?? 0)
      && event.clientY <= actor.bottom;
  }

  function positionDrag(event) {
    const viewport = scene.getBoundingClientRect();
    dragBowl.style.left = event.clientX - viewport.left + 'px';
    dragBowl.style.top = event.clientY - viewport.top + 'px';
    room.toggleAttribute('data-feed-target', overWhale(event));
  }

  function startDrag(event) {
    if (event.button !== 0 || !event.isPrimary || drag || !canFeed()) return;
    tableBowl.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    if (foodAction === 'walking') stopFoodAction();
    scheduleIdle();
  }

  function moveDrag(event) {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.moved = true;
      const width = tableBowl.firstElementChild.getBoundingClientRect().width;
      dragBowl.style.setProperty('--drag-width', width + 'px');
      room.dataset.dragging = '';
      dragBowl.hidden = false;
    }
    positionDrag(event);
  }

  function finishDrag(event) {
    if (!drag || (event && drag.id !== event.pointerId)) return;
    const feed = event?.type === 'pointerup' && drag.moved && canFeed() && overWhale(event);
    const pointer = drag.id;
    drag = undefined;
    if (tableBowl.hasPointerCapture(pointer)) tableBowl.releasePointerCapture(pointer);
    dragBowl.hidden = true;
    delete room.dataset.dragging;
    delete room.dataset.feedTarget;
    if (feed) eat(false);
    else scheduleIdle();
  }

  function poke() {
    if (lastPokeId) return;
    stopFoodAction();
    interacted = true;
    let frame = pose === 'sleep' ? 'sleep' : reactions[reactionIndex++ % reactions.length];
    if (pose === 'walk' && frame === 'sad') frame = 'happy';
    clearTimeout(tailTimer);
    delete character.dataset.tail;
    if (pose !== 'sleep' && !reducedMotion.matches && Math.random() < 0.28) {
      frame = pose === 'sit' ? 'sit' : 'happy';
      character.dataset.tail = '';
      tailTimer = setTimeout(() => { delete character.dataset.tail; }, 620);
    }
    clearTimeout(frameTimer);
    character.dataset.frame = frame;
    frameTimer = setTimeout(() => {
      character.dataset.frame = pose === 'walk' ? 'stand' : pose;
      queueBubblePosition();
    }, 3100);
    clearTimeout(bubbleTimer);
    bubble.hidden = true;
    clearTimeout(idleTimer);
    lastPokeId = report('poke');
    if (!lastPokeId) {
      setStatus('登录后可以收到鲸鲸的回复');
      scheduleIdle();
      return;
    }
    pokeButton.disabled = true;
    character.setAttribute('aria-busy', 'true');
    setStatus('正在等鲸鲸回应…');
    responseTimer = setTimeout(() => {
      finishPoke();
      setStatus('这次暂时没收到回复，可以再试一次');
      scheduleIdle();
    }, 100000);
    scheduleFood();
  }

  window.whaleNestReceive = receive;
  new MutationObserver(paintPackAction).observe(character, { attributes: true, attributeFilter: ['data-pose', 'data-frame'] });
  desktop?.addEventListener('message', event => receive(event.data));
  for (const button of poseButtons) {
    button.addEventListener('click', () => choosePose(button.dataset.pose, button.dataset.pose));
  }
  character.addEventListener('click', poke);
  pokeButton.addEventListener('click', poke);
  renderBowl();
  tableBowl.addEventListener('pointerdown', startDrag);
  tableBowl.addEventListener('pointermove', moveDrag);
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    tableBowl.addEventListener(event, finishDrag);
  }
  tableBowl.addEventListener('click', event => {
    if (event.detail === 0 && canFeed()) eat(false);
  });
  tableBowl.addEventListener('contextmenu', event => event.preventDefault());
  refillButton.addEventListener('click', refill);
  setInterval(() => {
    if (reducedMotion.matches || foodAction || pose !== 'stand' || character.dataset.frame !== 'stand') return;
    character.dataset.frame = 'blink';
    frameTimer = setTimeout(() => { character.dataset.frame = pose; }, 150);
  }, 5200);
  function refreshMotion() {
    if (document.hidden || reducedMotion.matches) {
      const finishSleep = goingToBed && !qqBusy;
      if (document.hidden) finishDrag();
      if (foodAction === 'walking' || document.hidden) stopFoodAction();
      if (moveTimer !== undefined) activity.hidden = true;
      stopMoving();
      if (finishSleep) choosePose('sleep', manualSleep ? 'sleep' : 'rest');
    }
    scheduleIdle();
  }
  document.addEventListener('visibilitychange', refreshMotion);
  reducedMotion.addEventListener?.('change', refreshMotion);
  new ResizeObserver(queueBubblePosition).observe(scene);
  scheduleIdle();
  receive(config);
}
