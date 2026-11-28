import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { getTheme } from '../../src/renderer/src/theme';
import { ThemePane } from '../../src/renderer/src/components/settings/ThemePane';
import { builtinTheme, type WorkbenchTheme, type ThemeListView } from '../../src/shared/theme';
import { currentApiMock } from './helpers/api-mock';

it('keeps surface opacity fixed, allows overlay opacity, and previews without overwriting the saved theme cache', async () => {
  const theme: WorkbenchTheme = { ...builtinTheme('dark')!, id: 'color-fixture', name: '测试配色', builtin: false };
  const view: ThemeListView = {
    activeId: theme.id, active: theme, globalThemeId: theme.id, dir: 'C:/themes',
    themes: [{ id: theme.id, name: theme.name, appearance: 'dark', builtin: false, preview: { bg: theme.colors['bg-panel'], ink: theme.colors.ink, accent: theme.colors.blue } }]
  };
  const mock = currentApiMock();
  mock.override('themes.list', () => Promise.resolve(view));
  mock.override('themes.get', () => Promise.resolve({ ok: true, theme }));
  mock.override('themes.activate', () => Promise.resolve({ ok: true, theme }));
  localStorage.setItem('muster.theme.cache.v1', 'saved-theme-cache');
  localStorage.setItem('muster.appearance.boot.v1', 'saved-boot-cache');
  render(<ThemePane />);
  const row = (key: string) => document.querySelector(`[data-settings-item="theme-color:${key}"]`)!;
  await waitFor(() => expect(row('bg-panel')).toBeTruthy());
  expect((row('bg-panel').querySelector('input[type="range"]') as HTMLInputElement).disabled).toBe(true);
  expect((row('background').querySelector('input[type="range"]') as HTMLInputElement).disabled).toBe(true);
  expect((row('hover-fill').querySelector('input[type="range"]') as HTMLInputElement).disabled).toBe(false);
  fireEvent.change(row('bg-panel').querySelector('input[type="text"]')!, { target: { value: '#181418' } });
  expect(localStorage.getItem('muster.theme.cache.v1')).toBe('saved-theme-cache');
  expect(localStorage.getItem('muster.appearance.boot.v1')).toBe('saved-boot-cache');
  fireEvent.change(row('bg-panel').querySelector('input[type="text"]')!, { target: { value: 'rgba(20,20,20,0.5)' } });
  expect(row('bg-panel').querySelector('input[type="text"]')!.classList.contains('is-bad')).toBe(true);
});


it('reapplies an edited draft when the selected theme becomes active externally', async () => {
  const theme: WorkbenchTheme = { ...builtinTheme('dark')!, id: 'draft-test', name: 'Draft', builtin: false };
  const meta = { id: theme.id, name: theme.name, appearance: 'dark' as const, builtin: false, preview: { bg: theme.colors['bg-panel'], ink: theme.colors.ink, accent: theme.colors.blue } };
  const view: ThemeListView = { activeId: theme.id, active: theme, globalThemeId: theme.id, dir: '/themes', themes: [meta] };
  const api = currentApiMock();
  api.override('themes.list', async () => view);
  api.override('themes.get', async () => ({ ok: true, theme }));
  render(<ThemePane/>);
  const row = () => document.querySelector('[data-settings-item="theme-color:bg-panel"]');
  await waitFor(() => expect(row()).toBeTruthy());
  fireEvent.change(row()!.querySelector('input[type="text"]')!, { target: { value: '#181418' } });
  act(() => api.emit('themes:changed', { activeId: 'other', active: theme, themes: [meta], globalThemeId: 'other' }));
  act(() => api.emit('themes:changed', { activeId: theme.id, active: theme, themes: [meta], globalThemeId: theme.id }));
  await waitFor(() => expect(getTheme().colors['bg-panel']).toBe('#181418'));
});
