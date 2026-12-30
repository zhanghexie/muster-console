import React from 'react';
import { createRoot } from 'react-dom/client';
import { builtinTheme } from '../../../src/shared/theme';
import { resolveAppearance } from '../../../src/shared/resolvedAppearance';
import { MailStudy, type MailView } from './MailStudy';
import './preview.css';

const params = new URLSearchParams(location.search);
const light = params.has('theme') ? params.get('theme') === 'light' : matchMedia('(prefers-color-scheme: light)').matches;
const theme = builtinTheme(light ? 'light' : 'dark')!;
const root = document.documentElement;
root.dataset.theme = theme.appearance;
root.style.colorScheme = theme.appearance;
for (const [name, value] of Object.entries(resolveAppearance(theme).cssVars)) root.style.setProperty(name, value);

const options = [['single', '逐封展开'], ['group', '合并往来'], ['original', '当前信纸']] as const;
const active: MailView = options.find(([key]) => key === params.get('view'))?.[0] ?? 'single';

createRoot(document.getElementById('root')!).render(
  <main className="ms-preview">
    <nav aria-label="信件展示方式">
      {options.map(([key, label]) => {
        const next = new URLSearchParams(params);
        next.set('view', key);
        return <a key={key} href={'?' + next} aria-current={key === active ? 'page' : undefined}>{label}</a>;
      })}
    </nav>
    <MailStudy view={active} />
  </main>
);
