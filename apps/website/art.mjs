// Use the same engine marks as the desktop harness picker.
export const engines = [
  ['openai.svg', 'Codex'], ['claude.svg','Claude Code'], ['geminicli-color.svg','Gemini CLI'],
  ['cursor.svg','Cursor'], ['github-copilot.svg','GitHub Copilot'], ['opencode.png','OpenCode'],
];

function mark(base, n) {
  const [file] = engines[n];
  return `<img src="${base}marks/${file}" width="32" height="32" class="engine-${file.split('.')[0]}" alt="">`;
}

export function engineList(base) {
  return `<ul class="engines">${engines.map(([,name],i)=>`<li>${mark(base,i)}${name}</li>`).join('')}</ul>`;
}

// Each curve passes through a different engine before meeting the app window.
// The viewport scales with the masthead, independently of product screenshots.
export function sky(base) {
  const anchors = [
    [1, 175, 150, -10],[2, 69, 295, 11],[3, 305, 345, -7],
    [0, 1244, 145, 11],[4, 1372, 287, -8],[5, 1148, 346, 9],
  ];
  return `<div class="sky" aria-hidden="true">
    <div class="horizon"></div>
    <svg class="tracks" viewBox="0 0 1440 640" preserveAspectRatio="none" fill="none">
      <defs>
        <linearGradient id="spectrum">
          <stop stop-color="#52bbb2"/><stop offset=".22" stop-color="#83fee2"/><stop offset=".51" stop-color="#f1ffff"/>
          <stop offset=".73" stop-color="#adc3ff"/><stop offset="1" stop-color="#916fe7"/>
        </linearGradient>
      </defs>
      <g stroke="url(#spectrum)" stroke-width=".9">
        <path d="M-20 24 Q80 49 175 150 T425 383 T924 585" opacity=".23"/>
        <path d="M-40 206 Q27 254 69 295 Q253 464 650 470" opacity=".25"/>
        <path d="M-100 120 Q65 152 305 345 Q420 439 876 536" opacity=".18"/>
        <path d="M1520 -32 Q1397 -10 1244 145 T898 439 T586 523" opacity=".24"/>
        <path d="M1540 170 Q1450 212 1372 287 Q1180 461 731 502" opacity=".3"/>
        <path d="M1526 105 Q1360 154 1148 346 Q1049 430 656 532" opacity=".24"/>
        ${Array.from({length:12},(_,i)=>`<path d="M-60 ${616+i*9} Q720 ${220-i*6} 1500 ${616+i*9}" opacity="${i === 0 ? .94 : (.24 / (i + 1)).toFixed(3)}"/>`).join('')}
      </g>
      <g fill="#a0f6df"><circle cx="175" cy="150" r="3"/><circle cx="69" cy="295" r="3"/><circle cx="305" cy="345" r="3"/></g>
      <g fill="#bcd6ff"><circle cx="1244" cy="145" r="3"/><circle cx="1372" cy="287" r="3"/><circle cx="1148" cy="346" r="3"/></g>
    </svg>
    ${anchors.map(([n,x,y,tilt])=>`<span class="satellite" style="left:${(x/14.4).toFixed(2)}%;top:${(y/6.4).toFixed(2)}%;--tilt:${tilt}deg">${mark(base,n)}</span>`).join('')}
  </div>`;
}

const symbols = {
  'workbench':'M2 5h20v14H2z M8.7 5v14M15.3 5v14',
  'mail':'M2 5h20v14H2z M2 6l10 8L22 6',
  'board':'M3 4h7v10H3z M14 4h7v16h-7z M3 18h7',
  'workflows':'M4 9v8a2 2 0 0 0 2 2h9M13 5h5a2 2 0 0 1 2 2v6M1 2h7v7H1zM16 15h7v7h-7z',
  'coding':'M7 6l-6 6 6 6M17 6l6 6-6 6M14 3l-4 18',
  'bookmarks':'M5 3h14v18l-7-5-7 5z',
  'browser':'M3 3h18v17H3zM3 8h18M6 5.5h1M9 5.5h1M12 11l5 3-2 .5 1.5 2.5-1.5.8-1.5-2.4L12 17z',
  'tools':'M2 3h7v7H2z M15 3h7v7h-7z M2 15h7v7H2z M15 18h7m-3.5-3.5v7',
  'mobile':'M6 2h12v20H6zM11 18h2',
  'expert':'M12 2l3.2 6.3L22 9.6l-5 4.9 1.1 7L12 18l-6.2 3.5 1.2-7-5-4.9 6.8-1.3z',
  'memory':'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  'check':'M3 13l6 6L21 5',
  'test':'M9 3h6M10 3v6L3 20q-.5 1 1 1h16q1.5 0 1-1L14 9V3M7 14h10',
  'report':'M5 2h10l5 5v15H5ZM9 12h7M9 16h5',
  'calendar':'M3 5h18v16H3z M7 2v6m10-6v6M3 11h18',
};
export const symbol = key => `<svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${symbols[key]}"/></svg>`;

// A reading aid for the example, separate from the recorded workflow UI.
export function route(t) {
  const node = (key,cn,en)=>`<span>${symbol(key)}${t(cn,en)}</span>`;
  return `<div class="route" role="img" aria-label="${t('拆解任务后并行执行与检查，汇总结果后等待人工确认。','Plan the work, run parallel tasks and checks, collect results and request approval.')}">
    <svg class="wires" aria-hidden="true" viewBox="0 0 1000 160" preserveAspectRatio="none" fill="none">
      <path d="M100 80H205C248 80 217 35 259 35H475C522 35 480 80 532 80H900 M205 80C248 80 217 125 259 125H475C522 125 480 80 532 80"/>
    </svg>
    ${node('calendar','拆解任务','Plan')}
    ${node('coding','执行任务','Build')}
    ${node('test','独立检查','Verify')}
    ${node('report','汇总结果','Combine')}
    ${node('check','人工确认','Approve')}
  </div>`;
}
