import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { provisionDataSync } from '../../integration/live/provision/provision-datasync';
import type { Env } from '../../integration/live/support/env';

describe('DataSync provisioning schema compatibility', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  for (const scenario of ['legacy', 'effective', 'extra payload', 'missing payload', 'changed projections']) {
    it(`checks ${scenario} class responses without making writes`, async () => {
      const desired = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../integration/live/provision/datasync-classes.json'), 'utf8'),
      );
      globalThis.fetch = async (url, options) => {
        assert.equal(options?.method, 'GET');
        const entity = String(url).endsWith('/entity-classes');
        const classes = entity ? desired.entityClasses : desired.relationshipClasses;
        const builtins = entity ? desired.expectedBuiltIns.entityClasses : desired.expectedBuiltIns.relationshipClasses;
        const data = classes.map((definition: any) => {
          const properties = structuredClone(definition.properties);
          if (scenario === 'effective') properties.push({ name: 'id', path: '/id', definedBy: 'platform' });
          if (scenario === 'extra payload') properties.push({ name: 'extra', path: '/payload/extra' });
          if (scenario === 'missing payload') properties.pop();
          if (scenario === 'changed projections') properties[0].projections = [{ name: '__default__' }];
          return { ...definition, ...(entity ? { level: 'SubKey' } : {}), properties };
        });
        return new Response(JSON.stringify({ data: [...builtins, ...data] }), { status: 200 });
      };
      const result = await provisionDataSync(
        {
          adminKey: 'offline',
          datasync: { publishKey: 'offline', subscribeKey: 'offline', secretKey: 'offline' },
          keysetIds: {},
          sharedSecured: false,
          missing: {},
        } as unknown as Env,
        { check: true },
      );
      assert.equal(result.writes, 0);
      assert.equal(result.ok, scenario === 'legacy' || scenario === 'effective');
    });
  }

  for (const kind of ['entity', 'relationship']) {
    for (const scenario of [
      'extra property',
      'missing property',
      'name',
      'path',
      'valueKind',
      'filtering',
      'isNullable',
    ]) {
      it(`blocks ${kind} ${scenario} drift without attempting a PUT`, async () => {
        const desired = JSON.parse(
          fs.readFileSync(path.resolve(__dirname, '../../integration/live/provision/datasync-classes.json'), 'utf8'),
        );
        globalThis.fetch = async (url, options) => {
          assert.equal(options?.method, 'GET', 'immutable drift must be blocked before any write');
          const entity = String(url).endsWith('/entity-classes');
          const classes = structuredClone(entity ? desired.entityClasses : desired.relationshipClasses);
          if (entity === (kind === 'entity')) {
            const properties = classes[0].properties;
            if (scenario === 'extra property')
              properties.push({ name: 'extra', path: '/payload/extra', valueKind: 'string' });
            else if (scenario === 'missing property') properties.pop();
            else properties[0][scenario] = scenario === 'isNullable' ? false : `different-${scenario}`;
          }
          const builtins = entity
            ? desired.expectedBuiltIns.entityClasses
            : desired.expectedBuiltIns.relationshipClasses;
          return new Response(
            JSON.stringify({ data: [...builtins, ...classes.map((c: any) => ({ ...c, level: 'SubKey' }))] }),
            { status: 200 },
          );
        };
        const result = await provisionDataSync(
          { adminKey: 'offline', datasync: { subscribeKey: 'offline' } } as unknown as Env,
          { check: false },
        );
        assert.equal(result.ok, false);
        assert.equal(result.writes, 0);
        assert.equal(result.problems.length, 1);
        assert.match(result.problems[0], /new class version/i);
      });
    }

    for (const scenario of ['projections', 'description', ...(kind === 'entity' ? ['ttl'] : [])]) {
      it(`still updates ${kind} ${scenario} drift`, async () => {
        const desired = JSON.parse(
          fs.readFileSync(path.resolve(__dirname, '../../integration/live/provision/datasync-classes.json'), 'utf8'),
        );
        let writes = 0;
        globalThis.fetch = async (url, options) => {
          if (options?.method === 'PUT') {
            writes += 1;
            const expected = kind === 'entity' ? desired.entityClasses[0] : desired.relationshipClasses[0];
            assert.deepEqual(JSON.parse(String(options.body)).data.properties, expected.properties);
            return new Response('{}', { status: 200 });
          }
          assert.equal(options?.method, 'GET');
          const entity = String(url).endsWith('/entity-classes');
          const classes = structuredClone(entity ? desired.entityClasses : desired.relationshipClasses);
          if (entity === (kind === 'entity')) {
            if (scenario === 'projections') classes[0].properties[0].projections = [{ name: '__default__' }];
            else if (scenario === 'description') classes[0].description = 'old description';
            else classes[0].config.ttlSec = 60;
          }
          const builtins = entity
            ? desired.expectedBuiltIns.entityClasses
            : desired.expectedBuiltIns.relationshipClasses;
          return new Response(
            JSON.stringify({ data: [...builtins, ...classes.map((c: any) => ({ ...c, level: 'SubKey' }))] }),
            { status: 200 },
          );
        };
        const result = await provisionDataSync(
          { adminKey: 'offline', datasync: { subscribeKey: 'offline' } } as unknown as Env,
          { check: false },
        );
        assert.equal(result.ok, true);
        assert.equal(result.writes, 1);
        assert.equal(writes, 1);
      });
    }
  }
});
