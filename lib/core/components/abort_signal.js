"use strict";
/**
 * Event Engine managed effects terminate signal module.
 *
 * @internal
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AbortSignal = exports.AbortError = void 0;
const subject_1 = require("./subject");
class AbortError extends Error {
    constructor() {
        super('The operation was aborted.');
        this.name = 'AbortError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.AbortError = AbortError;
/**
 * Event Engine stored effect processing cancellation signal.
 *
 * @internal
 */
class AbortSignal extends subject_1.Subject {
    /**
     * Notify listeners inside `abort()`.
     *
     * Managed-effect cancellation has to stop an in-flight request, including a retry that is only
     * waiting, before the state machine dispatches the next effect.
     */
    constructor() {
        super(true);
        this._aborted = false;
    }
    get aborted() {
        return this._aborted;
    }
    throwIfAborted() {
        if (this._aborted) {
            throw new AbortError();
        }
    }
    abort() {
        this._aborted = true;
        this.notify(new AbortError());
    }
}
exports.AbortSignal = AbortSignal;
