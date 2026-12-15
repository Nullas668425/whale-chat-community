// Original vector art. Furniture is drawn separately from the room and its hit areas.
const palettes = [
  ['#66b5cd', '#c4edeb', '#377c9a'],
  ['#cf926a', '#ffe0ac', '#95574c'],
  ['#af97ce', '#eaddff', '#7766a6'],
  ['#76b897', '#d6efbf', '#42877b'],
  ['#f6b964', '#fff2b8', '#d68448'],
  ['#e18ca0', '#ffdee3', '#a85071'],
];
function backdrop() {
  return `<svg viewBox="0 0 900 600" class="ocean" xmlns="http://www.w3.org/2000/svg">
 <defs>
 <linearGradient id="wall" x2="0" y2="1"><stop stop-color="#73b2c2"/><stop offset="1" stop-color="#c3e8dc"/></linearGradient>
 <linearGradient id="sea" x2="0.3" y2="1"><stop stop-color="#aaf4ec"/><stop offset=".52" stop-color="#40b7ce"/><stop offset="1" stop-color="#2c6895"/></linearGradient>
 <linearGradient id="planks" x2="0" y2="1"><stop stop-color="#e4ac83"/><stop offset=".35" stop-color="#fae0b9"/><stop offset="1" stop-color="#ecc297"/></linearGradient>
 <pattern id="grain" width="290" height="84" patternUnits="userSpaceOnUse"><path d="M0 0H290M0 42H290M62 0v42M188 42v42" stroke="#9b6349" stroke-width="2" opacity=".32"/><path d="M0 3H290M0 45H290M90 27h35m10 0h52M14 65h134m-88 8h40m116-12h58" stroke="#fff7d5" stroke-width="2" opacity=".45"/></pattern>
 <pattern id="boards" width="60" height="180" patternUnits="userSpaceOnUse"><path d="M1 0V180" stroke="#45758c" stroke-opacity=".25" stroke-width="3"/><path d="M4 0V180" stroke="#efffe9" opacity=".4" stroke-width="2"/></pattern>
 <clipPath id="glass"><rect x="320" y="14" width="260" height="128" rx="64"/></clipPath>
 <g id="fish"><path d="M0 0q15-15 32 0Q15 15 0 0l-8 6V-6Z" fill="#ebfffa"/><circle cx="24" cy="-1" r="1.4" fill="#276486"/></g>
 <g id="star"><path d="M0-12Q2-1 10 0Q2 2 0 12Q-2 2-10 0Q-2-1 0-12" fill="#fff9c0"/></g>
 </defs>
 <path fill="url(#wall)" d="M0 0h900v180H0z"/><path fill="url(#boards)" d="M0 0h900v180H0z"/>
 <rect y="154" width="900" height="446" fill="url(#planks)"/><rect y="155" width="900" height="445" fill="url(#grain)"/>
 <path stroke="#935c4e" stroke-width="18" d="M0 155h900"/><path stroke="#ffdeab" stroke-width="11" d="M0 150h900"/>
 <rect x="306" y="9" width="288" height="152" rx="76" fill="#527b89" opacity=".5"/>
 <rect x="309" y="3" width="282" height="150" rx="75" fill="#fff4d3" stroke="#886554" stroke-width="4"/>
 <g clip-path="url(#glass)"><rect x="320" y="14" width="260" height="128" fill="url(#sea)"/>
 <path d="M400 0l-96 150h80L435 0m18 0l-56 150h18L463 0" fill="white" opacity=".18"/>
 <g fill="#245d86" opacity=".6"><path d="M300 148Q350 84 397 127Q435 96 491 125Q542 75 605 124V150Z"/></g>
 <g class="school" opacity=".8"><use href="#fish" x="380" y="70"/><use href="#fish" transform="translate(425 48) scale(.7)"/><use href="#fish" transform="translate(365 93) scale(.6)"/></g>
 <g stroke="white" stroke-width="2" fill="none" opacity=".65"><circle cx="500" cy="83" r="8"/><circle cx="514" cy="57" r="5"/><circle cx="530" cy="43" r="3"/></g></g>
 <rect x="320" y="14" width="260" height="128" rx="64" stroke="#567485" stroke-width="5" fill="none"/>
 <path d="M0 10Q145 135 310 17M590 17Q745 135 900 10" fill="none" stroke="#527d80" stroke-width="3"/>
 ${[35, 87, 142, 200, 254, 646, 700, 758, 813, 865].map((x, i) => `<g transform="translate(${x} ${[37, 65, 75, 71, 52][i < 5 ? i : 9 - i]})"><circle r="15" fill="#ffefa6" opacity=".32"/><circle r="7" fill="#fff6ba" stroke="#fffbe5" stroke-width="3"/></g>`).join('')}
 <use href="#star" x="271" y="102"/><use href="#star" x="633" y="112"/><use href="#star" x="75" y="93"/>
 <path fill="#fffbd4" opacity=".18" d="M340 165h215L335 600H0v-58zM583 165h24L426 600h-60z"/>
 </svg>`;
}
function furniture(f, on = false, amount = 3) {
  const alt = f.style;
  const [base, l, d] = palettes[f.color],
    c = alt ? d : base;
  const rect = (x, y, w, h, r, fill, extra = '') =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;
  const circle = (x, y, r, fill) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
  const star = `<path d="M0-16L4-5L16-5L7 3L10 15L0 8L-10 15L-7 3L-16-5L-4-5Z" fill="${l}"/>`;
  const icon = alt
    ? star
    : `<path d="M-22 1Q-17-16 0-12Q14-11 15 0Q17-8 24-6Q23 4 15 5Q2 18-16 10Q-23 7-22 1Z" fill="${l}"/>${circle(-11, 0, 1.6, d)}`;
  const legs = [-98, 83].map((x) => rect(x, 15, 14, 34, 5, d)).join('');
  let art = '';
  switch (f.kind) {
    case 'bed':
      art =
        rect(-118, -57, 236, 121, 18, d) +
        rect(-119, -68, 238, 118, 17, '#b27558') +
        rect(-112, -68, 224, 111, 21, '#fff1cd') +
        rect(-108, -66, 48, 107, 16, '#deccb9') +
        rect(-105, -59, 44, 87, 13, '#fffef5') +
        rect(-59, -66, 168, 108, 13, c) +
        rect(-62, -66, 24, 108, 9, l) +
        `<path d="M-31-60v97M84-60v97" stroke="${d}" stroke-dasharray="4 5"/>${icon}
   <g transform="translate(53 -34) scale(.5)">${star}</g><g transform="translate(49 17) scale(.65)">${star}</g>` +
        rect(-120, -81, 12, 135, 5, '#d39568') +
        rect(107, -73, 13, 127, 5, '#e5a779');
      break;
    case 'wardrobe':
      art =
        rect(-55, -95, 110, 135, 6, d) +
        rect(-61, -124, 122, 153, 9, c) +
        rect(-64, -133, 128, 18, 7, l) +
        rect(-53, -107, 106, 102, 8, d) +
        rect(-51, 1, 102, 20, 5, l) +
        rect(-10, 9, 20, 4, 2, d) +
        [-51, 2]
          .map(
            (x, i) =>
              `<g class="door door${i}">${rect(x, -105, 49, 97, 7, l)}${rect(x + 6, -97, 37, 80, 15, c)}${circle(x + (i ? 9 : 40), -50, 4, '#ffe59d')}</g>`,
          )
          .join('') +
        `<g transform="translate(0 -121) scale(.48)">${star}</g>`;
      break;
    case 'rug':
      art = `<ellipse rx="121" ry="63" fill="${d}"/><ellipse ry="58" rx="116" fill="${c}"/><ellipse rx="106" ry="50" fill="none" stroke="${l}" stroke-width="3" stroke-dasharray="${alt ? '2 6' : '10 5'}"/><g transform="scale(2)">${icon}</g>`;
      break;
    case 'table':
      art =
        legs +
        rect(-111, -76, 222, 107, 12, d) +
        rect(-112, -88, 224, 105, alt ? 29 : 13, c) +
        rect(-106, -82, 212, 92, alt ? 24 : 9, l) +
        `<path d="M-93 -52h186M-93 -22h186" stroke="${c}" opacity=".55" stroke-width="2"/>`;
      break;
    case 'chair':
      art =
        rect(-37, -4, 12, 42, 4, d) +
        rect(25, -4, 12, 42, 4, d) +
        rect(-39, -85, 78, 86, 13, d) +
        rect(-37, -85, 74, 56, 13, c) +
        `<g transform="translate(0 -58) scale(.78)">${icon}</g>` +
        rect(-44, -29, 88, 52, 13, d) +
        rect(-44, -37, 88, 51, 13, l) +
        rect(-36, -31, 72, 40, 12, c);
      break;
    case 'plant':
      art = `<path d="M0-8Q-55-24-23-55Q-5-51 0-8Q-29-87 6-79Q23-66 0-8Q15-65 32-46Q34-22 0-8" fill="#469674" stroke="#245e5d"/>
   <path d="M0-5L4-64M0-8L-22-42M0-8L25-38" stroke="#abe6ab" fill="none"/>
   <path d="M-24-17h48l-6 36h-36Z" fill="${c}"/>${rect(-27, -23, 54, 11, 4, l)}<g transform="scale(.42)">${icon}</g>`;
      break;
    case 'lamp':
      art = `<ellipse cy="8" rx="19" ry="8" fill="${d}"/>${rect(-3, -34, 6, 42, 3, c)}<path d="M-13-53H13L23-25Q0-18-23-25Z" fill="${on ? '#fff4ad' : c}"/>${circle(0, -55, 4, l)}<path d="M15-24v13" stroke="${d}"/>`;
      break;
    case 'book':
      art =
        rect(-24, -17, 48, 31, 3, d) +
        rect(-23, -19, 46, 30, 3, c) +
        `<g class="page"><path d="M-22-18Q-12-21 0-16Q12-21 22-18V7Q11 4 0 9Q-10 4-22 7Z" fill="#fff9e5"/><path d="M0-16V8M-18-11h13m-13 6h12m11-6h13M6-5h12" stroke="${d}" stroke-width="1.4"/></g>`;
      break;
    case 'cup':
      art = `<circle cx="12" cy="-7" r="7" stroke="${d}" fill="none" stroke-width="4"/>${rect(-14, -20, 26, 30, 8, c)}<ellipse cy="-18" cx="-1" rx="13" ry="5" fill="#924f43" stroke="${l}"/><g transform="translate(-1 -3) scale(.34)">${star}</g>`;
      break;
    case 'bowl':
      art = `<g stroke="#36527b" stroke-width="1.5">
        <path d="M-19-5Q-17 13 0 13Q17 13 19-5Z" fill="#f5f9ff"/>
        <ellipse cy="-5" rx="19" ry="6" fill="${l}"/>
        ${amount ? '<path d="M-17 -5Q-16 -12 -10 -12Q-6 -19 0 -16Q6 -18 11 -12Q16 -11 17 -5Q0 2 -17 -5Z" fill="#fffdf2" stroke="#d9c6a6"/>' : ''}
        <path d="M-12 9Q0 16 12 9" fill="none" stroke="${c}" stroke-width="2"/>
        <g transform="translate(0 5) scale(.33)">${icon.replace(l, '#3565a4')}</g>
      </g>`;
      break;
  }
  const [w, h] = types[f.kind];
  if (alt)
    art += `<g transform="translate(0 ${f.kind === 'wardrobe' ? -40 : 0}) scale(${props.includes(f.kind) ? 0.28 : 0.55})">${star}</g>`;
  return `<svg viewBox="${-w / 2} ${-h / 2} ${w} ${h}" xmlns="http://www.w3.org/2000/svg" overflow="visible" stroke="#704a4b" stroke-width="${props.includes(f.kind) ? 1.4 : 2.5}" stroke-linejoin="round">${art}</svg>`;
}
