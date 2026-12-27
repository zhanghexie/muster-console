import ts from 'typescript';

test('shared Markdown previews resolve their declaration files from the mobile installation', () => {
  const mobilePath = (file: string) => ts.sys.resolvePath(file).replaceAll('\\', '/');
  const preview = mobilePath('../../src/shared/markdownPreview.ts');
  const config = ts.getParsedCommandLineOfConfigFile(mobilePath('tsconfig.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: diagnostic => { throw new Error(String(diagnostic.messageText)); },
  });
  if (!config) throw new Error('Missing mobile TypeScript configuration');
  expect(config.errors).toEqual([]);
  // A desktop node_modules in the checkout must not mask missing mobile types in CI.
  for (const name of ['mdast', 'remark-math']) {
    const { resolvedModule } = ts.resolveModuleName(name, preview, config.options, ts.sys);
    if (!resolvedModule) throw new Error(`Cannot resolve ${name} from shared Markdown`);
    expect(mobilePath(resolvedModule.resolvedFileName).startsWith(mobilePath('node_modules') + '/')).toBe(true);
    expect(resolvedModule.extension).toBe(ts.Extension.Dts);
  }
});
