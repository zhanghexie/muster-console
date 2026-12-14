const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', async () => {
  try {
    const { iterations, rows } = await ipcRenderer.invoke('perf-config');
    const times = [];
    for (let i = 0; i < iterations + 5; i++) {
      const start = performance.now();
      const page = await ipcRenderer.invoke('perf-page');
      if (i >= 5) times.push(performance.now() - start);
      if (page.total !== rows || page.messages.length !== 120 || page.messages.at(-1).id !== 'm' + (rows - 1)) throw new Error('Wrong page');
    }
    times.sort((a, b) => a - b);
    const p = q => times[Math.ceil(times.length * q) - 1];
    ipcRenderer.send('perf-complete', { ipcP50Ms: p(.5), ipcP95Ms: p(.95), ipcP99Ms: p(.99), ipcMaxMs: p(1) });
  } catch { ipcRenderer.send('perf-complete', null); }
}, { once: true });
