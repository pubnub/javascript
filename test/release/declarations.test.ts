import assert from 'assert';
import path from 'path';
import * as ts from 'typescript';

describe('published TypeScript declarations', () => {
  it('type-checks the complete public bundle without skipLibCheck', function () {
    this.timeout(30000);

    const program = ts.createProgram([path.resolve(__dirname, '../../lib/types/index.d.ts')], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      skipLibCheck: false,
      noEmit: true,
      types: ['node'],
    });
    const diagnostics = ts.getPreEmitDiagnostics(program);

    assert.strictEqual(
      diagnostics.length,
      0,
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (fileName) => fileName,
        getCurrentDirectory: () => process.cwd(),
        getNewLine: () => '\n',
      }),
    );
  });

  it('shows API selection and App Context field guidance in TypeScript hovers', function () {
    this.timeout(30000);

    const fileName = path.join(__dirname, 'consumer.ts');
    const source = `
      import PubNub from '../..';
      declare const pubnub: PubNub;
      pubnub.dataSync.getUser({ id: 'user' });
      pubnub.objects.setUUIDMetadata({ data: { type: 'staff.admin', status: 'active' } });
      pubnub.objects.setChannelMetadata({ channel: 'room', data: { type: 'chat', status: 'open' } });
      pubnub.objects.setMemberships({ channels: [{ id: 'room', type: 'guest', status: 'active' }] });
      pubnub.objects.setChannelMembers({ channel: 'room', uuids: [{ id: 'user', type: 'guest', status: 'active' }] });
    `;
    const service = ts.createLanguageService({
      getCompilationSettings: () => ({ module: ts.ModuleKind.NodeNext, strict: true, types: ['node'] }),
      getScriptFileNames: () => [fileName],
      getScriptVersion: () => '1',
      getScriptSnapshot(name) {
        const text = name === fileName ? source : ts.sys.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
    });

    const hover = (position: number) => {
      const info = service.getQuickInfoAtPosition(fileName, position);
      assert.ok(info, `Missing hover at ${source.slice(position, position + 30)}`);
      assert.ok(!info.tags?.some((tag) => tag.name === 'deprecated'));
      return ts.displayPartsToString(info.documentation);
    };

    try {
      const diagnostics = service.getSemanticDiagnostics(fileName);
      assert.deepStrictEqual(
        diagnostics.map((diagnostic) => diagnostic.messageText),
        [],
      );
      const objects = hover(source.indexOf('objects'));
      assert.match(objects, /legacy/i);
      assert.match(objects, /supported/i);
      assert.match(objects, /pubnub\.dataSync/);
      const dataSync = hover(source.indexOf('dataSync'));
      assert.match(dataSync, /recommended.*new apps/i);
      assert.match(dataSync, /pubnub\.objects/);
      for (const field of source.matchAll(/\b(type|status):/g)) {
        const limits = hover(field.index);
        assert.match(limits, /50 characters/);
        assert.match(limits, /periods/i);
        assert.match(limits, /hyphens/i);
        assert.match(limits, /underscores/i);
      }
    } finally {
      service.dispose();
    }
  });
});
