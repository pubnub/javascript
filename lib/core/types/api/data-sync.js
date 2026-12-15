"use strict";
/**
 * PubNub DataSync API type definitions.
 *
 * Types for Entity Class CRUD operations.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.serializeDataSyncSort = serializeDataSyncSort;
exports.toJsonPatchOperations = toJsonPatchOperations;
exports.validateJsonPatchInput = validateJsonPatchInput;
/**
 * Serialize a {@link DataSyncSort} into the query value the service expects.
 *
 * A raw string is passed through unchanged. An object is turned into a list of `field:order`
 * entries (a `null` direction emits the bare field name, letting the service apply its default
 * ascending order). Mirrors the App Context `getAllChannelMetadata` sort handling.
 *
 * @internal
 */
function serializeDataSyncSort(sort) {
    if (typeof sort === 'string')
        return sort;
    return Object.entries(sort !== null && sort !== void 0 ? sort : {}).map(([option, order]) => (order !== null ? `${option}:${order}` : option));
}
/**
 * Convert user-friendly patch input to JSON Patch operations (request format).
 *
 * `path`/`from` are passed through verbatim — callers supply the exact RFC 6901 pointer. Do not
 * reintroduce dot-notation translation here: splitting on `.` makes stored field names that
 * contain a `.` unaddressable.
 *
 * - When `operations` is given, it is mapped in place: order is kept and nothing is merged or
 *   deduplicated. `value` is only sent for add/replace/test, and `from` only for move/copy.
 * - Otherwise each key in `add` becomes an "add" operation, then `replace`, `remove` entries,
 *   `move` pairs, `copy` pairs, and `test` keys, in that fixed order.
 *
 * @internal
 */
function toJsonPatchOperations(input) {
    const { add, replace, remove, move, copy, test, operations } = input;
    const ops = [];
    if (operations) {
        for (const operation of operations) {
            switch (operation.op) {
                case 'remove':
                    ops.push({ op: 'remove', path: operation.path });
                    break;
                case 'move':
                case 'copy':
                    ops.push({ op: operation.op, from: operation.from, path: operation.path });
                    break;
                case 'add':
                case 'replace':
                case 'test':
                    ops.push({ op: operation.op, path: operation.path, value: operation.value });
                    break;
            }
        }
        return ops;
    }
    if (add) {
        for (const [path, value] of Object.entries(add)) {
            ops.push({ op: 'add', path, value });
        }
    }
    if (replace) {
        for (const [path, value] of Object.entries(replace)) {
            ops.push({ op: 'replace', path, value });
        }
    }
    if (remove) {
        for (const path of remove) {
            ops.push({ op: 'remove', path });
        }
    }
    if (move) {
        for (const { from, path } of move) {
            ops.push({ op: 'move', from, path });
        }
    }
    if (copy) {
        for (const { from, path } of copy) {
            ops.push({ op: 'copy', from, path });
        }
    }
    if (test) {
        for (const [path, value] of Object.entries(test)) {
            ops.push({ op: 'test', path, value });
        }
    }
    return ops;
}
/**
 * Validate JSON Patch input before a request is sent.
 *
 * Returns the error message for the first problem found, or `undefined` when the input is valid.
 * Checks that `operations` is not mixed with the grouped fields, that it is not empty, and that
 * every operation has the fields its `op` needs. The types already require these, so this only
 * catches JavaScript callers and untyped input.
 *
 * @internal
 */
function validateJsonPatchInput(input) {
    const { add, replace, remove, move, copy, test, operations } = input;
    const hasGrouped = [add, replace, test].some((record) => record !== undefined && Object.keys(record).length > 0) ||
        [remove, move, copy].some((list) => list !== undefined && list.length > 0);
    const atLeastOne = 'At least one of operations, add, replace, remove, move, copy, or test must be provided';
    if (operations === undefined)
        return hasGrouped ? undefined : atLeastOne;
    if (hasGrouped)
        return 'operations cannot be combined with add, replace, remove, move, copy, or test';
    if (operations.length === 0)
        return atLeastOne;
    for (let index = 0; index < operations.length; index++) {
        const operation = operations[index];
        const error = (() => {
            if (typeof operation !== 'object' || operation === null)
                return 'it must be an object';
            if (typeof operation.path !== 'string')
                return 'path must be a string';
            switch (operation.op) {
                case 'add':
                case 'replace':
                case 'test':
                    return 'value' in operation ? undefined : 'value is required';
                case 'remove':
                    return undefined;
                case 'move':
                case 'copy':
                    return typeof operation.from === 'string' ? undefined : 'from must be a string';
                default:
                    return 'op must be one of add, replace, remove, move, copy, or test';
            }
        })();
        if (error)
            return `Patch operation ${index} is invalid: ${error}`;
    }
    return undefined;
}
