export function installStyles(id, css) {
  if (typeof document === 'undefined') return () => {};
  const existing = document.querySelector(`style[data-plugin-css="${id}"]`);
  if (existing) return () => {};
  const style = document.createElement('style');
  style.dataset.plugin = '@xmanrui/dsh-im';
  style.dataset.pluginCss = id;
  style.textContent = css;
  document.head.appendChild(style);
  return () => style.remove();
}
