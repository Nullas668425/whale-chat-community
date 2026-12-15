// Presentation only. The server controls the route, arrival times and furniture interactions.
// Pin the ends of each leg to its timestamps, including the moment the bowl is picked up.
function progress(u, rampIn, rampOut) {
  const scale = 1 / (1 - (rampIn + rampOut) / 2);
  if (u < rampIn) return (scale * u * u) / (2 * rampIn);
  if (u > 1 - rampOut) return 1 - (scale * (1 - u) ** 2) / (2 * rampOut);
  return scale * (u - rampIn / 2);
}

export function stride(task, at) {
  if (!task || task.done || at < task.steps[0].t || at >= task.arrive) return null;
  let total = 0, leg, facing = 1;
  const { steps, edge, pickup } = task;
  const boarding = at >= edge;
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1], b = steps[i];
    // Keep stepping over the last stretch to a bed or chair, with a fresh
    // cadence for the shorter time the server allocates to getting seated.
    if ((a.t >= edge) !== boarding) continue;
    // A stationary reach divides two walks. Finish each with feet together.
    if (pickup != null && (a.t >= pickup) !== (at >= pickup)) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    if (a.t <= at && Math.abs(dx) > Math.abs(dy) * 0.25) facing = Math.sign(dx);
    const length = Math.hypot(dx, dy);
    if (at >= a.t && at < b.t && length > 0) {
      const dt = b.t - a.t;
      const ramp = Math.min(0.28, 190 / dt);
      const k = progress((at - a.t) / dt,
        i === 1 || a.t === pickup || a.t === edge ? ramp : 0,
        b.t === edge || b.t === task.arrive || b.t === task.reach || b.t === pickup ? ramp : 0);
      leg = { x: a.x + dx * k, y: a.y + dy * k, dx, dy, distance: total + length * k };
    }
    total += length;
  }
  if (!leg) return null;
  // Tie the cycle to distance, not wall time. A turn or sync never restarts a footstep.
  const { x, y, dx, dy, distance } = leg;
  const direction = Math.abs(dy) > 1.65 * Math.abs(dx)
    ? dy < 0 ? 'away' : 'toward'
    : dx < 0 ? 'left' : 'right';
  // The planted shoe travels about 116 source pixels under the body per step.
  // At room scale that is 36 units. Use the passing pose at each endpoint.
  const count = boarding ? 2 : Math.max(1, Math.round(total / 36));
  const cycle = (distance / total) * count * 4;
  const beat = Math.round(cycle);
  const phase = (beat + 2) % 8;
  const weight = Math.min(1, distance / 16, (total - distance) / 16);
  const sway = weight * Math.sin(cycle * Math.PI / 4);
  const vertical = direction === 'away' || direction === 'toward';
  // Smooth weight transfer. No discontinuous position change at a cel boundary.
  const shift = Math.sin(cycle * Math.PI / 2) * Math.min(0.95, total / count / 30);
  return { x, y, direction, distance, phase, facing,
    offset: vertical ? sway * 1.8 : shift * weight * Math.sign(dx) };
}

export function walkFrame({ direction, phase, facing }, carry, outfit) {
  const col = Math.round(phase / 2) % 4;
  if (direction === 'toward') return { sheet: carry ? 'bring' : 'front', col };
  if (direction === 'away') return { sheet: 'back', col };
  if (carry) return { sheet: 'serve', col: phase % 4, flip: facing < 0 };
  return { sheet: 'side' + outfit, col: phase, flip: direction === 'left' };
}

// Source coordinates of the horizontal body anchor and the floor contact.
// The three profile sheets have one outfit each and two rows of four beats.
const profileSoles = [
  [427, 429, 430, 429, 425, 427, 427, 426],
  [429, 430, 431, 432, 425, 428, 428, 430],
  [428, 429, 430, 430, 425, 427, 427, 427],
];
const anchors = {
  lap: [186, 548, 910, 1272],
  quiet: [190, 551, 914, 1276],
  front: [188, 550, 912, 1274],
  back: [197, 544, 897, 1247],
  bring: [188, 550, 912, 1274],
  serve: [198, 560, 922, 1284],
  reach: [184, 546, 908, 1270],
};
export function frameRect(sheet, row, col) {
  if (sheet.startsWith('side')) {
    const left = Math.round((col % 4) * 443.5);
    const top = col >= 4 ? 444 : 0;
    const sole = top + profileSoles[row][col];
    return [left + 2, top + 2, left + 440, top + 441, left + 241, sole, 0.861];
  }
  const start = row * 362;
  const sole = { lap: 356, quiet: 350, back: [352, 349, 352, 350][col],
    bring: [355, 353, 355, 354][col], front: [355, 352, 355, 353][col],
    serve: [350, 351, 352, 351][col], reach: 354 }[sheet];
  return [col * 362 + 4, start + 1, (col + 1) * 362 - 4, start + 360,
    anchors[sheet][col], start + sole, sheet === 'lap' ? 0.91 : 1.053];
}

// Normalized reach from empty hands (0) to a bowl held against the chest (1).
// Play it backwards when setting the bowl down. No timeouts to lose during sync.
export function bowlTransfer(task, now) {
  if (task?.action !== 'eat' || task.reach == null || now < task.reach || now >= task.pickup) return null;
  const elapsed = (now - task.reach) / (task.pickup - task.reach);
  const u = task.returning ? 1 - elapsed : elapsed;
  const col = u < 0.41 ? 0 : u < 0.63 ? 1 : u < 0.82 ? 2 : 3;
  return { u, col };
}
