/* global describe, beforeEach, afterEach, it */

import { expect } from 'chai';

import { SubscriptionWorkerMiddleware } from '../../src/transport/subscription-worker/subscription-worker-middleware';
import { TransportRequest } from '../../src/core/types/transport-request';
import StatusCategory from '../../src/core/constants/categories';

/**
 * Cancellation ordering for requests routed to the subscription `SharedWorker`.
 *
 * `send-request` is posted only after the async access token parse, while `AbortSignal` cancellation runs
 * synchronously. A cancel must not reach the worker before the request it cancels.
 */
describe('SubscriptionWorkerMiddleware cancellation', () => {
  const testGlobal = global as unknown as Record<string, unknown>;
  const originalGlobals: Record<string, unknown> = {};
  let posted: { type: string; identifier?: string; request?: { identifier: string } }[];
  let port: { onmessage?: (event: { data: unknown }) => void };
  let middleware: SubscriptionWorkerMiddleware;
  let requestIndex = 0;

  const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const subscribeRequest = (): TransportRequest =>
    ({
      path: '/v2/subscribe/demo/channel-1/0',
      method: 'GET',
      origin: 'https://ps.pndsn.com',
      queryParameters: { uuid: 'user' },
      headers: {},
      timeout: 310,
      cancellable: true,
      compressible: false,
      identifier: `request-${++requestIndex}`,
    }) as unknown as TransportRequest;

  const requestEvents = () =>
    posted
      .filter((event) => event.type === 'send-request' || event.type === 'cancel-request')
      .map((event) => `${event.type}:${event.type === 'send-request' ? event.request!.identifier : event.identifier}`);

  beforeEach(() => {
    posted = [];
    port = {};

    for (const name of ['SharedWorker', 'localStorage', 'window']) originalGlobals[name] = testGlobal[name];

    testGlobal.SharedWorker = function FakeSharedWorker(this: { port: unknown }) {
      this.port = Object.assign(port, {
        start: () => {},
        postMessage: (event: (typeof posted)[number]) => posted.push(event),
      });
    };
    testGlobal.localStorage = { getItem: () => null, setItem: () => {} };
    testGlobal.window = { addEventListener: () => {} };

    const noop = () => {};
    middleware = new SubscriptionWorkerMiddleware({
      clientIdentifier: 'client',
      subscriptionKey: 'demo',
      userId: 'user',
      workerUrl: '/pubnub.worker.js',
      sdkVersion: '1.0.0',
      workerOfflineClientsCheckInterval: 10,
      workerUnsubscribeOfflineClients: false,
      workerLogLevel: 0,
      announceSuccessfulHeartbeats: false,
      announceFailedHeartbeats: false,
      heartbeatInterval: 10,
      transport: {} as never,
      logger: { debug: noop, trace: noop, error: noop, warn: noop, info: noop } as never,
    } as never);
  });

  afterEach(() => {
    for (const name of Object.keys(originalGlobals)) {
      if (originalGlobals[name] === undefined) delete testGlobal[name];
      else testGlobal[name] = originalGlobals[name];
    }
  });

  const markWorkerReady = () => port.onmessage!({ data: { type: 'shared-worker-connected' } });

  it('should not send a request canceled before send-request is posted', async () => {
    markWorkerReady();
    const request = subscribeRequest();
    const [promise, controller] = middleware.makeSendable(request);

    controller!.abort('Cancel request');
    let rejection: { category?: string } | undefined;
    await promise.catch((error) => (rejection = error));
    await flushMicrotasks();

    expect(rejection?.category).to.equal(StatusCategory.PNCancelledCategory);
    expect(requestEvents()).to.deep.equal([]);
  });

  it('should send only the replacement request after an immediate cancel', async () => {
    markWorkerReady();
    const first = subscribeRequest();
    const second = subscribeRequest();

    const [firstPromise, firstController] = middleware.makeSendable(first);
    firstPromise.catch(() => {});
    firstController!.abort('Cancel request');
    middleware.makeSendable(second);
    await flushMicrotasks();

    expect(requestEvents()).to.deep.equal([`send-request:${second.identifier}`]);
  });

  it('should post cancel-request after send-request once the request was posted', async () => {
    markWorkerReady();
    const request = subscribeRequest();
    const [promise, controller] = middleware.makeSendable(request);
    promise.catch(() => {});
    await flushMicrotasks();

    controller!.abort('Cancel request');

    expect(requestEvents()).to.deep.equal([
      `send-request:${request.identifier}`,
      `cancel-request:${request.identifier}`,
    ]);
  });

  it('should drop a queued send and cancel pair when the worker is not ready yet', async () => {
    const request = subscribeRequest();
    const [promise, controller] = middleware.makeSendable(request);
    promise.catch(() => {});
    await flushMicrotasks();

    controller!.abort('Cancel request');
    markWorkerReady();

    expect(requestEvents()).to.deep.equal([]);
  });
});
