/** New callers of a privileged entry point must be reviewed as a trust boundary. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../src/main/', import.meta.url));
const scheduler = 'agent/providers/schedulerCatalogTool.ts';
const gui = 'agentSession/tools/catalogHostTools.ts';
const shell = 'protocol/shellApi.ts';
const extension = 'extensions/executeExtensionHostTool.ts';
const workflow = 'workflow/wiring.ts';
const queue = 'tasks/delegateQueue.ts';
const composer = 'tasks/composerObjectReferences.ts';
const issuers = new Map([
  ['runAsHuman', ['ipc/sessions.ts']],
  ['runWithDeliveryOrigin', ['agent/orchestrator/turnExecution.ts', 'agent/providers/piProvider.ts']],
  ['runAsSchedulerTool', [scheduler, queue, composer]],
  ['runAsSchedulerJob', [workflow, 'cliRuns/wiring.ts']],
  ['runAsWorkerTool', [gui, shell, extension, queue]],
  ['runAsAgentSession', [composer]],
  ['runAsHostTool', [shell, extension, queue]],
  ['executeTool', [scheduler, gui, shell, extension, workflow]]
]);
const seen = new Set();
const scopeFile = 'agent/agentScope.ts';
const executorFile = 'capabilities/executor.ts';
const entryPoints = new Set([executorFile, 'agentSession/tools/gateway.ts', 'extensions/extensionToolCaller.ts',
  ...[...issuers.values()].flat()]);
const trustedModule = /(?:^|\/)(?:agentScope|deliveryOrigin|executor)$/;
const nameOf = specifier => (specifier.propertyName ?? specifier.name).text;
for (const entry of fs.readdirSync(root, { recursive: true })) {
  if (!entry.endsWith('.ts')) continue;
  const file = entry.split(path.sep).join('/');
  const source = fs.readFileSync(path.join(root, entry), 'utf8');
  if (!/agentScope|deliveryOrigin|AsyncLocalStorage|executor/.test(source)) continue;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const imported = new Set();
  const dispatch = new Set();
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || !trustedModule.test(node.moduleSpecifier.text)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings) continue;
    assert.ok(ts.isNamedImports(bindings), file + ' needs named imports for identity review');
    for (const specifier of bindings.elements) {
      const name = nameOf(specifier);
      imported.add(name);
      const allowed = issuers.get(name);
      if (!allowed) continue;
      assert.ok(allowed.includes(file), file + ' must not issue ' + name + ' without an authenticated boundary');
      seen.add(name);
      if (name === 'executeTool') dispatch.add(specifier.name.text);
    }
  }
  assert.ok(!imported.has('currentAgentSessionId') || !imported.has('isSchedulerInvocation'),
    file + ' must use one discriminated principal when choosing between roles');
  let stores = 0;
  function visit(node) {
    if (ts.isNewExpression(node) && node.expression.getText(ast) === 'AsyncLocalStorage') stores++;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && dispatch.has(node.expression.text)) {
      const options = node.arguments[3];
      assert.ok(options && ts.isObjectLiteralExpression(options) &&
        options.properties.some(p => p.name?.getText(ast) === 'execution'), file + ' must pass the live execution to executeTool');
    }
    if (file === executorFile && ts.isFunctionDeclaration(node) && node.name?.text === 'executeTool') {
      const options = node.parameters[3];
      assert.ok(options && !options.initializer && !options.questionToken && ts.isTypeLiteralNode(options.type) &&
        options.type.members.some(p => p.name?.getText(ast) === 'execution' && !p.questionToken),
        'executeTool must require an explicit execution');
    }
    ts.forEachChild(node, visit);
  }
  if (dispatch.size || file === executorFile || source.includes('AsyncLocalStorage')) visit(ast);
  if (file === scopeFile) assert.equal(stores, 1, 'all roles share one AsyncLocalStorage');
  if (entryPoints.has(file)) {
    assert.equal(stores, 0, file + ' must use the shared execution instead of a separate ambient identity');
  }
}
assert.deepEqual(seen, new Set(issuers.keys()), 'remove retired issuers from the boundary list');
console.log('agent-execution-boundaries: ok');
