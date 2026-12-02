/**
 * Event Engine managed effects terminate signal module.
 *
 * @internal
 */

import { Subject } from './subject';

export class AbortError extends Error {
  name = 'AbortError';

  constructor() {
    super('The operation was aborted.');

    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Event Engine stored effect processing cancellation signal.
 *
 * @internal
 */
export class AbortSignal extends Subject<AbortError> {
  private _aborted = false;

  /**
   * Notify listeners inside `abort()`.
   *
   * Managed-effect cancellation has to stop an in-flight request, including a retry that is only
   * waiting, before the state machine dispatches the next effect.
   */
  constructor() {
    super(true);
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
