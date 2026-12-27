import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Run only the self-contained design study. Never connect it to the desktop bridge.
type StudyDom = { window: Window & typeof globalThis };
const fixture = (globalThis as unknown as { jsdom: StudyDom }).jsdom;
const Study = fixture.constructor as new (source: string, options: {
  runScripts: 'dangerously'; url: string; beforeParse(w: StudyDom['window']): void;
}) => StudyDom;
const source = readFileSync('docs/prototypes/board-status/index.html', 'utf8');
let dom: StudyDom;
let doc: Document;
const get = (selector: string) => {
  const node = doc.querySelector<HTMLElement>(selector);
  if (!node) throw new Error('Missing study control ' + selector);
  return node;
};
const click = (selector: string) => get(selector).click();
const task = (id: string) => '[data-task="' + id + '"]';
const act = (id: string) => click('[data-do="' + id + '"]');
const lane = (id: string) => get(task(id)).closest<HTMLElement>('[data-lane]')?.dataset.lane;
const cards = () => [...doc.querySelectorAll<HTMLElement>('[data-task]')].map(c => c.dataset.task).sort();

beforeEach(() => {
  dom = new Study(source, {
    url: 'https://fixture.invalid/board-study', runScripts: 'dangerously',
    beforeParse(w) { w.HTMLElement.prototype.scrollIntoView = () => {}; }
  });
  doc = dom.window.document;
});
afterEach(() => dom.window.close());

describe('Muster board status design study', () => {
  it('compares identical snapshots without losing the anomaly, the selected task or a pending reply', () => {
    const initial = cards();
    expect(initial).toHaveLength(10);
    expect(new Set(initial).size).toBe(10);
    expect(get('#exceptions').textContent).toContain('Wayland');
    expect(lane('fix')).toBe('work');
    expect(lane('ask')).toBe('you');
    expect(lane('accept')).toBe('you');
    click(task('ask'));
    click('#phase');
    expect(cards()).toEqual(initial);
    expect(lane('ask')).toBe('build');
    expect(lane('accept')).toBe('review');
    expect(lane('pending')).toBe('verify');
    expect(get('#name').textContent).toContain('离线消息');
    expect(get('#only-n').textContent).toBe('3');
    click('#next');
    expect(cards()).toEqual(initial);
  });
  it('reading clears the dot but leaves the task pending until the user decides', () => {
    expect(doc.querySelectorAll('.read-dot')).toHaveLength(2);
    click(task('ask'));
    expect(doc.querySelectorAll('.read-dot')).toHaveLength(1);
    expect(doc.activeElement).toBe(get('#name'));
    expect(get('#only-n').textContent).toBe('3');
    click('#locate');
    expect(doc.activeElement).toBe(get(task('ask')));
    act('week');
    expect(lane('ask')).toBe('work');
    expect(get(task('ask')).textContent).toContain('7 天');
    expect(get('#only-n').textContent).toBe('2');
    click('#reset');
    expect(doc.querySelectorAll('.read-dot')).toHaveLength(2);
  });
  it('requires actual acceptance before showing the corrected report as an archived success', () => {
    expect(get(task('linux')).closest('#exceptions')).toBeTruthy();
    for (const expected of ['核验中', '补做中', '等调度', '待验收']) {
      act('advance');
      expect(get(task('linux')).textContent).toContain(expected);
      expect(lane('linux')).toBe(expected === '待验收' ? 'you' : 'work');
      expect(get(task('linux')).querySelector('.ok')).toBeNull();
      expect(cards()).toHaveLength(10);
    }
    expect(get('#only-n').textContent).toBe('4');
    act('redo');
    expect(lane('linux')).toBe('work');
    expect(get('#only-n').textContent).toBe('3');
    act('advance');
    act('advance');
    act('advance');
    expect(lane('linux')).toBe('result');
    expect(get(task('linux')).querySelector('.ok')?.textContent).toBe('已验收');
    expect(get('#archive-n').textContent).toBe('4');
    click('#archive');
    expect(cards()).toContain('linux');
    expect(cards()).toContain('end');
    click('#board');
    expect(cards()).not.toContain('end');
    expect(get(task('checked')).querySelector('.ok')).toBeNull();
    expect(cards().filter(id => id === 'linux')).toHaveLength(1);
  });
  it('can step back to the lost receipt and restart without changing other decisions', () => {
    click(task('auth'));
    act('approve');
    click('#demo');
    act('advance');
    expect(get('#exceptions').childElementCount).toBe(0);
    act('back');
    expect(get('#exceptions').childElementCount).toBe(1);
    expect(lane('auth')).toBe('work');
    click('#reset');
    expect(lane('auth')).toBe('you');
  });
  it('does not treat a deferred, rejected or declined request as success', () => {
    click(task('accept'));
    act('hold');
    expect(lane('accept')).toBe('other');
    act('restore');
    expect(lane('accept')).toBe('you');
    act('return');
    expect(lane('accept')).toBe('work');
    click(task('auth'));
    act('deny');
    expect(lane('auth')).toBe('other');
    click('#board');
    expect(cards()).not.toContain('auth');
  });
  it('filters actionable work down to zero without sending actions to a hidden task', () => {
    click('#only');
    expect(cards()).toEqual(['accept', 'ask', 'auth']);
    for (const [id, op] of [['ask', 'month'], ['accept', 'accept'], ['auth', 'approve']]) {
      click(task(id));
      act(op);
      expect(cards()).not.toContain(id);
      expect(get('#notice').classList.contains('sr')).toBe(false);
      expect(get('#notice').textContent).toContain(op === 'accept' ? '最近结果' : '进行中');
    }
    expect(cards()).toHaveLength(0);
    expect(get('#only-n').textContent).toBe('0');
    expect(doc.querySelectorAll('[data-do]')).toHaveLength(1);
    act('showAll');
    expect(get('#notice').classList.contains('sr')).toBe(true);
    expect(get('#exceptions').textContent).toContain('跟进中断');
    expect(lane('accept')).toBe('result');
  });
  it('keeps drafts out of active work until explicitly started', () => {
    expect(cards()).not.toContain('draft2');
    click('#todo');
    click(task('draft2'));
    act('start');
    expect(lane('draft2')).toBe('work');
    expect(get('#board-n').textContent).toBe('11');
    expect(get('#todo-n').textContent).toBe('1');
  });
});
