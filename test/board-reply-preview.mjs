import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';
import ts from 'typescript';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = createFixtureDirectory(root, 'board-reply-preview-');
try {
  const compile = createSharedCompiler(root, tmp);
  const load = async p => import(pathToFileURL(compile(p)).href);
  const { boardReplyLine, boardReplyPartsLine, guiReplyLine, schedulerReplyLine } = await load('shared/boardReplyPreview.ts');
  const { persistEntry } = await load('main/agentSession/host/base.ts');
  const { SessionPersister } = await load('main/sessions/persister.ts');
  assert.equal(boardReplyLine('第一句。第二句！'), '第二句！');
  assert.equal(boardReplyLine('First sentence. Last sentence.'), 'Last sentence.');
  assert.equal(boardReplyLine('第一行\n最后一行'), '最后一行');
  assert.equal(boardReplyPartsLine(['旧句。最', '后一句。']), '最后一句。');
  assert.equal(boardReplyLine('如果画面有异常，我来排查。玩得开心！ 🏁'), '玩得开心！ 🏁');
  assert.equal(boardReplyPartsLine(['游戏已启动。玩得开心！', '\n🏁']), '玩得开心！ 🏁');
  assert.equal(boardReplyLine('The game is ready. Have fun! 🏁🎉'), 'Have fun! 🏁🎉');
  assert.equal(boardReplyLine('🏁'), '🏁');
  assert.equal([...boardReplyLine('😀'.repeat(300))].length, 240);
  // The last sentence must remain parseable even when a delimiter crosses parts.
  assert.equal(boardReplyLine('第一句。按 `test --help; echo ok` 继续。'), '按 `test --help; echo ok` 继续。');
  assert.equal(boardReplyPartsLine(['第一句。详见 [报告](https://example.org/a(b)?', 'page=2&x=y)。']), '详见 [报告](https://example.org/a(b)?page=2&x=y)。');
  assert.equal(boardReplyLine('完成。**检查通过！**请复核。'), '**检查通过！**请复核。');
  assert.equal(boardReplyLine('前文。看 ![预览](https://example.org/image.png?size=4)。'), '看 ![预览](https://example.org/image.png?size=4)。');
  assert.equal(boardReplyLine('示例\n```ts\nconst v = ok ? 1 : 2;\n```\n'), '`const v = ok ? 1 : 2;`');
  assert.equal(boardReplyLine('前文。看 https://example.org/report?day=2。'), '看 https://example.org/report?day=2。');
  assert.equal(boardReplyLine('前文。请查看 [长链接](https://example.org/' + 'x'.repeat(300) + ')。'), '请查看 长链接。');
  assert.equal(boardReplyLine('1. 设计\n2. **检查**'), '2. **检查**');
  assert.equal(boardReplyLine('完成。下一句！'), '下一句！');
  const messages = [
    { role: 'assistant', parts: [{ kind: 'text', text: '旧回复' }] },
    { role: 'user', parts: [{ kind: 'text', text: '用户内容' }] },
    { role: 'assistant', parts: [{ kind: 'thinking', text: '思考' }, { kind: 'text', text: '第一句。' }, { kind: 'tool', tool: { output: '工具日志' } }, { kind: 'text', text: '最后一句。' }] },
    { role: 'assistant', host: true, parts: [{ kind: 'text', text: '宿主通知' }] }
  ];
  assert.equal(guiReplyLine(messages), '最后一句。');
  const newInput = { role: 'user', parts: [{ kind: 'text', text: '只要图片' }] };
  const picture = { id: 'pic', role: 'assistant', parts: [], images: [{}], finishedAt: 90 };
  assert.equal(guiReplyLine([...messages, newInput]), '', 'do not carry the previous answer into a new turn');
  assert.equal(guiReplyLine([...messages, newInput, picture]), '', 'a picture must not be paired with older prose');
  assert.equal(guiReplyLine([picture], '旧页中的正文'), '', 'cold tail cannot reuse the earlier page for an image');
  assert.equal(guiReplyLine([messages.at(-1)], '上一页'), '上一页', 'host-only pages do not imply a new input');
  assert.equal(schedulerReplyLine([{ role: 'assistant', content: '不应显示', parts: [{kind:'thinking',text:'思考'}, {kind:'tool',tool:{output:'日志'}}] }]), '');
  assert.equal(schedulerReplyLine([{ role: 'assistant', content: '旧', parts: [{kind:'text', text:'前一句。最后一句。'}] }, {role:'assistant', content:'本地提示', local:true}]), '最后一句。');
  let saved, preview;
  const entry = { sessionId: 's', messages, clearing: false };
  const host = { ctx: { sessions: { setBoardReplyPreview: (id, value) => { preview = [id, value]; } } }, store: { save: (...args) => { saved = args; } } };
  persistEntry(host, entry, 'replace');
  assert.deepEqual(preview, ['s', '最后一句。']);
  assert.equal(saved[0], 's');
  entry.clearing = true; preview = undefined; saved = undefined;
  persistEntry(host, entry, 'replace');
  assert.equal(preview, undefined, 'late writes during clear cannot restore an old preview');
  assert.equal(saved, undefined);
  // Exercise the real session registry mutator and its ordinary serialization path.
  const source = ts.createSourceFile('sessions.ts', fs.readFileSync(path.join(root, 'src/main/sessions.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionsService');
  const method = declaration.members.find(member => member.name?.getText(source) === 'setBoardReplyPreview');
  const emitted = ts.transpileModule(`class Fixture { ${method.getText(source)} }; exports.Fixture=Fixture;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {}; new Function('exports', emitted)(exports);
  let durable = [], broadcasts = 0;
  const session = { id: 's', type: 'terminal', name: '旧会话' };
  const registry = Object.assign(new exports.Fixture(), { sessions: [session], broadcast: () => broadcasts++ });
  const persister = new SessionPersister({ saveSessions: sessions => { durable = JSON.parse(JSON.stringify(sessions)); } }, () => registry.sessions);
  registry.persist = () => persister.schedule();
  registry.setBoardReplyPreview('s', guiReplyLine(messages), { updatedAt: 55, preview: '最后一句。' }, { id: 'a', finishedAt: 55 });
  persister.flush();
  assert.equal(durable[0].boardReplyPreview, '最后一句。', 'preview survives ordinary registry serialization');
  registry.setBoardReplyPreview('s', '最后一句。');
  assert.equal(broadcasts, 1, 'unchanged preview does not trigger another broadcast');
  assert.deepEqual(durable[0].boardReply, { id: 'a', finishedAt: 55 });
  registry.setBoardReplyPreview('s', '', null);
  persister.flush();
  assert.equal(durable[0].boardReplyPreview, undefined, 'clearing removes persisted preview');
  assert.equal(durable[0].boardReply, undefined, 'clearing history must remove the result receipt');
  assert.equal(broadcasts, 2);
  console.log('board reply metadata projection ok');
} finally {
  const resolved = fs.realpathSync(tmp), parent = fs.realpathSync(path.join(root, '.tmp'));
  assert.equal(path.dirname(resolved), parent);
  assert.ok(path.basename(resolved).startsWith('board-reply-preview-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
