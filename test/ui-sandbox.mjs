/**
 * 固定开发沙箱重置后的离线基准检查。
 * 验证：
 *   1. demo-playground HTML、PDF、WebM、WAV、SVG 与指南内容
 *   2. 预设多会话管理与多样化业务胶囊状态 (active, done, waiting, error)
 *   3. 仓库和媒体资产格式基准
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const { PRODUCT_BRAND } = createRequire(import.meta.url)('../src/shared/productIdentity.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const sandboxDir = path.join(repoRoot, '.dev-sandbox');
const workspacesDir = path.join(sandboxDir, 'workspaces');
const userDataDir = path.join(sandboxDir, 'userData');

// 1. 前置重置沙箱
console.log('=== [UI Sandbox Test] 1. 前置重置沙箱仓库 ===');
execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'reset-dev-sandbox.mjs')], {
  stdio: 'inherit'
});

function runOfflineAssertions() {
  console.log('=== [UI Sandbox Test] 2. 运行离线沙箱基准断言 ===');
  const pgDir = path.join(workspacesDir, 'demo-playground');
  const feDir = path.join(workspacesDir, 'demo-frontend');
  const beDir = path.join(workspacesDir, 'demo-backend');

  // 1. 目录存在性
  assert.ok(fs.existsSync(pgDir), 'demo-playground 目录存在');
  assert.ok(fs.existsSync(feDir), 'demo-frontend 目录存在');
  assert.ok(fs.existsSync(beDir), 'demo-backend 目录存在');

  // 2. Git 存在性
  assert.ok(fs.existsSync(path.join(pgDir, '.git')), 'playground git 存在');
  assert.ok(fs.existsSync(path.join(feDir, '.git')), 'frontend git 存在');
  assert.ok(fs.existsSync(path.join(beDir, '.git')), 'backend git 存在');

  // 3. demo-playground 富媒体资产断言
  const htmlContent = fs.readFileSync(path.join(pgDir, 'docs/dashboard.html'), 'utf-8');
  assert.ok(htmlContent.includes('<canvas') && htmlContent.includes(`<title>${PRODUCT_BRAND} `), 'HTML 仪表盘内容完整');

  const pdfBuf = fs.readFileSync(path.join(pgDir, 'docs/architecture-report.pdf'));
  assert.ok(pdfBuf.toString('ascii', 0, 8).startsWith('%PDF-1.4'), 'PDF 文件头合法');

  const wavBuf = fs.readFileSync(path.join(pgDir, 'assets/notification-chime.wav'));
  assert.ok(wavBuf.toString('ascii', 0, 4) === 'RIFF' && wavBuf.toString('ascii', 8, 12) === 'WAVE', 'WAV 文件头合法');

  const webmBuf = fs.readFileSync(path.join(pgDir, 'assets/demo-screencast.webm'));
  assert.ok(webmBuf.length > 100, 'WebM 视频非空且有效');

  const svgContent = fs.readFileSync(path.join(pgDir, 'assets/workbench-architecture.svg'), 'utf-8');
  assert.ok(svgContent.includes('<svg') && svgContent.includes('虚拟屏'), 'SVG 架构图内容完整');

  const guideContent = fs.readFileSync(path.join(pgDir, 'docs/features-guide.md'), 'utf-8');
  assert.ok(guideContent.includes('虚拟屏') && guideContent.includes('大爆炸') && guideContent.includes('右键识屏'), '特性指南完整');

  // 4. 预设会话断言
  const sessions = JSON.parse(fs.readFileSync(path.join(userDataDir, 'sessions.json'), 'utf-8'));
  assert.ok(Array.isArray(sessions) && sessions.length >= 4, '预设会话数量 >= 4');
  const kinds = sessions.map((s) => s.liveStatus?.kind);
  assert.ok(kinds.includes('active') && kinds.includes('done') && kinds.includes('waiting') && kinds.includes('error'), '胶囊状态覆盖完整');

  console.log('PASS: 3 个固定测试仓库、全格式富媒体和多会话离线校验全部通过！');
}

try {
  runOfflineAssertions();
} catch (err) {
  console.error('FAIL ui-sandbox:', err);
  process.exit(1);
}
