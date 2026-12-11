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
});
