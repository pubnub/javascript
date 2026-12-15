/**
 * Unit tests for the DataSync JSON Patch conversion helpers (pure logic).
 *
 * `toJsonPatchOperations` maps the SDK's user-friendly input to RFC 6902 operations on the wire
 * (op ∈ add | remove | replace | move | copy | test).
 *
 */

import assert from 'assert';

import { toJsonPatchOperations, validateJsonPatchInput } from '../../../src/core/types/api/data-sync';

describe('DataSync JSON Patch conversion', () => {
  describe('toJsonPatchOperations', () => {
    it('maps add / replace / remove', () => {
      const ops = toJsonPatchOperations({
        add: { '/payload/phone': '+15550100' },
        replace: { '/payload/creditScore': 810 },
        remove: ['/payload/city'],
      });

      assert.deepStrictEqual(ops, [
        { op: 'add', path: '/payload/phone', value: '+15550100' },
        { op: 'replace', path: '/payload/creditScore', value: 810 },
        { op: 'remove', path: '/payload/city' },
      ]);
    });

    it('maps move with a `from` pointer', () => {
      const ops = toJsonPatchOperations({
        move: [{ from: '/payload/legacyName', path: '/payload/displayName' }],
      });

      assert.deepStrictEqual(ops, [{ op: 'move', from: '/payload/legacyName', path: '/payload/displayName' }]);
    });

    it('maps copy with a `from` pointer', () => {
      const ops = toJsonPatchOperations({
        copy: [{ from: '/payload/displayName', path: '/payload/previousName' }],
      });

      assert.deepStrictEqual(ops, [{ op: 'copy', from: '/payload/displayName', path: '/payload/previousName' }]);
    });

    it('maps test with an expected value', () => {
      const ops = toJsonPatchOperations({ test: { '/payload/status': 'active' } });

      assert.deepStrictEqual(ops, [{ op: 'test', path: '/payload/status', value: 'active' }]);
    });

    it('passes paths through verbatim — no `.` → `/` translation, no leading `/` added', () => {
      const ops = toJsonPatchOperations({
        add: { '/payload/user.name': 'Alice' },
        replace: { '/payload/config.ttlSec': 60 },
        remove: ['/payload/a.b.c'],
        move: [{ from: '/payload/legacy.name', path: '/payload/display.name' }],
        copy: [{ from: '/payload/display.name', path: '/payload/previous.name' }],
        test: { 'payload.status': 'active' },
      });

      assert.deepStrictEqual(ops, [
        // A `.` inside a segment addresses the literal stored key `user.name`.
        { op: 'add', path: '/payload/user.name', value: 'Alice' },
        { op: 'replace', path: '/payload/config.ttlSec', value: 60 },
        { op: 'remove', path: '/payload/a.b.c' },
        { op: 'move', from: '/payload/legacy.name', path: '/payload/display.name' },
        { op: 'copy', from: '/payload/display.name', path: '/payload/previous.name' },
        // Dot notation is no longer interpreted: it goes out exactly as written (no leading `/`).
        { op: 'test', path: 'payload.status', value: 'active' },
      ]);
    });

    it('emits grouped input in a fixed order: add, replace, remove, move, copy, test', () => {
      const ops = toJsonPatchOperations({
        add: { '/a': 1 },
        replace: { '/b': 2 },
        remove: ['/c'],
        move: [{ from: '/d', path: '/e' }],
        copy: [{ from: '/f', path: '/g' }],
        test: { '/h': 3 },
      });

      assert.deepStrictEqual(
        ops.map((o) => o.op),
        ['add', 'replace', 'remove', 'move', 'copy', 'test'],
      );
    });

    it('returns an empty array when nothing is provided', () => {
      assert.deepStrictEqual(toJsonPatchOperations({}), []);
    });

    describe('operations (ordered input)', () => {
      it('sends the test guard before the replace it protects, exactly as written', () => {
        const ops = toJsonPatchOperations({
          operations: [
            { op: 'test', path: '/payload/count', value: 5 },
            { op: 'replace', path: '/payload/count', value: 6 },
          ],
        });

        assert.deepStrictEqual(ops, [
          { op: 'test', path: '/payload/count', value: 5 },
          { op: 'replace', path: '/payload/count', value: 6 },
        ]);
      });

      it('expresses sequences the grouped fields cannot: remove then add on one path', () => {
        const ops = toJsonPatchOperations({
          operations: [
            { op: 'remove', path: '/payload/tier' },
            { op: 'add', path: '/payload/tier', value: 'gold' },
          ],
        });

        assert.deepStrictEqual(ops, [
          { op: 'remove', path: '/payload/tier' },
          { op: 'add', path: '/payload/tier', value: 'gold' },
        ]);
      });

      it('expresses copy before replacing its source, and move after add', () => {
        const ops = toJsonPatchOperations({
          operations: [
            { op: 'copy', from: '/payload/name', path: '/payload/previousName' },
            { op: 'replace', path: '/payload/name', value: 'Bob' },
            { op: 'add', path: '/payload/alias', value: 'B' },
            { op: 'move', from: '/payload/alias', path: '/payload/nick' },
          ],
        });

        assert.deepStrictEqual(ops, [
          { op: 'copy', from: '/payload/name', path: '/payload/previousName' },
          { op: 'replace', path: '/payload/name', value: 'Bob' },
          { op: 'add', path: '/payload/alias', value: 'B' },
          { op: 'move', from: '/payload/alias', path: '/payload/nick' },
        ]);
      });

      it('keeps repeated paths and repeated test guards', () => {
        const ops = toJsonPatchOperations({
          operations: [
            { op: 'test', path: '/payload/tags/0', value: 'a' },
            { op: 'add', path: '/payload/tags/-', value: 'x' },
            { op: 'add', path: '/payload/tags/-', value: 'y' },
            { op: 'test', path: '/payload/tags/0', value: 'a' },
          ],
        });

        assert.strictEqual(ops.length, 4);
        assert.deepStrictEqual(
          ops.map((o) => o.op),
          ['test', 'add', 'add', 'test'],
        );
      });

      it('does not send `value` for remove or `from` for add/replace/test', () => {
        const ops = toJsonPatchOperations({
          operations: [
            { op: 'remove', path: '/payload/a' },
            { op: 'replace', path: '/payload/b', value: null },
            { op: 'test', path: '/payload/c', value: 0 },
          ],
        });

        assert.deepStrictEqual(ops, [
          { op: 'remove', path: '/payload/a' },
          { op: 'replace', path: '/payload/b', value: null },
          { op: 'test', path: '/payload/c', value: 0 },
        ]);
        assert.strictEqual('value' in ops[0], false);
        assert.strictEqual('from' in ops[1], false);
      });

      it('passes paths verbatim, including a `.` inside a segment', () => {
        const ops = toJsonPatchOperations({
          operations: [{ op: 'add', path: '/payload/user.name', value: 'Alice' }],
        });

        assert.deepStrictEqual(ops, [{ op: 'add', path: '/payload/user.name', value: 'Alice' }]);
      });
    });
  });

  describe('validateJsonPatchInput', () => {
    it('accepts a valid ordered list and a valid grouped input', () => {
      assert.strictEqual(validateJsonPatchInput({ operations: [{ op: 'remove', path: '/payload/a' }] }), undefined);
      assert.strictEqual(validateJsonPatchInput({ replace: { '/payload/a': 1 } }), undefined);
    });

    it('rejects operations combined with any grouped field', () => {
      assert.strictEqual(
        validateJsonPatchInput({
          operations: [{ op: 'remove', path: '/payload/a' }],
          replace: { '/payload/b': 2 },
        }),
        'operations cannot be combined with add, replace, remove, move, copy, or test',
      );
    });

    it('rejects an empty operations list and an empty grouped input', () => {
      const atLeastOne = 'At least one of operations, add, replace, remove, move, copy, or test must be provided';

      assert.strictEqual(validateJsonPatchInput({ operations: [] }), atLeastOne);
      assert.strictEqual(validateJsonPatchInput({}), atLeastOne);
      assert.strictEqual(validateJsonPatchInput({ replace: {}, remove: [] }), atLeastOne);
    });

    it('reports the first invalid operation by index', () => {
      assert.strictEqual(
        validateJsonPatchInput({
          operations: [
            { op: 'remove', path: '/payload/a' },
            // @ts-expect-error - intentionally missing `value` to exercise runtime validation.
            { op: 'add', path: '/payload/b' },
          ],
        }),
        'Patch operation 1 is invalid: value is required',
      );
    });

    it('rejects a move or copy without a string `from`', () => {
      assert.strictEqual(
        validateJsonPatchInput({
          // @ts-expect-error - intentionally missing `from` to exercise runtime validation.
          operations: [{ op: 'move', path: '/payload/b' }],
        }),
        'Patch operation 0 is invalid: from must be a string',
      );
    });

    it('rejects an operation without a string path and an unknown op', () => {
      assert.strictEqual(
        validateJsonPatchInput({
          // @ts-expect-error - intentionally missing `path` to exercise runtime validation.
          operations: [{ op: 'remove' }],
        }),
        'Patch operation 0 is invalid: path must be a string',
      );
      assert.strictEqual(
        validateJsonPatchInput({
          // @ts-expect-error - intentionally unknown op to exercise runtime validation.
          operations: [{ op: 'increment', path: '/payload/a', value: 1 }],
        }),
        'Patch operation 0 is invalid: op must be one of add, replace, remove, move, copy, or test',
      );
    });
  });
});
