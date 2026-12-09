/**
 * Read the public export surface of a TypeScript module straight from its AST.
 *
 * Test fixtures stub real source modules, so a hand written export list drifts as
 * soon as the product code gains or renames an export (esbuild then fails with
 * "No matching export").  Scanning the source keeps the stub aligned by
 * construction and lets callers reject names they cannot model instead of
 * silently emitting `undefined`.
 *
 * kind: 'function' | 'class' | 'value' | 'binding' | 'unknown'
 *   - function: function declaration, arrow or function expression
 *   - class:    class, `declare class`
 *   - value:    locally declared const/let/var with a non-function initializer
 *   - binding:  re-export / `import`ed name (cannot inspect through the export)
 *   - unknown:  the export clause points at something we could not classify
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function variableKind(decl) {
  const init = decl.initializer;
  if (!init) return 'value';
  if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return 'function';
  return 'value';
}

/** Named declarations in one source file, keyed by local name. */
function localDeclarations(sourceFile) {
  const declarations = new Map();
  const imports = new Map();

  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, 'function');
    else if (ts.isClassDeclaration(node) && node.name) declarations.set(node.name.text, 'class');
    else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) declarations.set(decl.name.text, variableKind(decl));
      }
    } else if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
      const clause = node.importClause;
      if (clause.name) imports.set(clause.name.text, 'binding');
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const spec of clause.namedBindings.elements) {
          if (spec.isTypeOnly) continue;
          imports.set(spec.name.text, 'binding');
        }
      }
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        imports.set(clause.namedBindings.name.text, 'binding');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { declarations, imports };
}

/**
 * Export entries of one TypeScript source file, in source order.
 * @returns {{name: string, kind: string}[]}
 */
export function collectExports(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const { declarations, imports } = localDeclarations(source);
  const exported = new Map();

  const add = (name, kind) => exported.set(name, { name, kind });

  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) add(statement.name.text, 'function');
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) add(statement.name.text, 'class');
    } else if (ts.isVariableStatement(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) add(decl.name.text, variableKind(decl));
      }
    } else if (ts.isExportDeclaration(statement)) {
      // `export {A}` / `export {A as B}` / `export {A} from './x'` / `export type {A}`.
      // Must be handled unconditionally: the product code re-exports imported
      // bindings this way, and esbuild requires them to exist on the stub.
      const clause = statement.exportClause;
      const typeOnlyDeclaration = Boolean(statement.isTypeOnly);
      if (clause && ts.isNamedExports(clause)) {
        for (const spec of clause.elements) {
          if (typeOnlyDeclaration || spec.isTypeOnly) continue; // erased at compile time
          const name = spec.name.text;
          if (statement.moduleSpecifier) {
            add(name, 'binding');
            continue;
          }
          const local = (spec.propertyName ?? spec.name).text;
          add(name, declarations.get(local) ?? imports.get(local) ?? 'unknown');
        }
      } else if (clause && ts.isNamespaceExport(clause)) {
        add(clause.name.text, 'binding');
      }
    } else if (ts.isExportAssignment(statement)) {
      add('default', ts.isArrowFunction(statement.expression) || ts.isFunctionExpression(statement.expression) ? 'function' : 'value');
    }
  }
  return [...exported.values()];
}

function hasModifier(node, kind) {
  return Boolean(node.modifiers?.some((modifier) => modifier.kind === kind));
}

/** Resolve `specifier` relative to `fromFile` and return the existing file, or throw. */
export function resolveRelativeSource(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`[ts-exports] cannot resolve '${specifier}' from ${fromFile}`);
}
