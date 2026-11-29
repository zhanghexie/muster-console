import fs from 'node:fs';
import ts from 'typescript';
import { createHash } from 'node:crypto';

/** Exercise actual methods without starting the Electron service graph. */
export function compileApprovalMethods(file, className, names, bindings) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
  const methods = names.map(name => declaration.members.find(member => member.name?.getText(source) === name).getText(source));
  const code = ts.transpileModule(`class Fixture { ${methods.join('\n')} } exports.Fixture = Fixture;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {};
  const scope = {
    createHash,
    currentAgentWorkspaceId: () => undefined,
    taskWorktreeOwnership: JSON.stringify,
    shouldSkipIntegrateConfirm: () => false,
    shouldNotifyUserOnIntegrateFail: () => false,
    bindApprovedIntegration: (_git, assertCurrent) => ({ assertCurrent }),
    usesTaskWorktreeLifecycle: () => false,
    beginTaskWorktreeOperation: () => ({ release() {} }),
    AUTO_MERGE_POLICY_VERSION: 1,
    ...bindings
  };
  new Function('exports', ...Object.keys(scope), code)(exports, ...Object.values(scope));
  return exports.Fixture;
}
