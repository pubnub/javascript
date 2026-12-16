import nock from 'nock';
import { expect } from 'chai';

import StatusCategory from '../../src/core/constants/categories';
import PubNub from '../../src/node/index';
import utils from '../utils';

/**
 * Heartbeat retry cancellation with the legacy subscription manager (`enableEventEngine: false`).
 */
describe('legacy heartbeat retry', () => {
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  let client: PubNub;
  let heartbeats: string[];
  let statuses: { category?: string; operation?: string }[];
  let failFirstHeartbeat: boolean;

  before(() => nock.disableNetConnect());
  after(() => nock.enableNetConnect());

  beforeEach(() => {
    nock.cleanAll();
    heartbeats = [];
    statuses = [];
    failFirstHeartbeat = true;

    client = new PubNub({
      subscribeKey: 'demo',
      publishKey: 'demo',
      userId: 'legacy-heartbeat-retry-user',
      enableEventEngine: false,
      autoNetworkDetection: true,
      announceFailedHeartbeats: true,
      heartbeatInterval: 60,
      retryConfiguration: PubNub.LinearRetryPolicy({
        delay: 2,
        maximumRetry: 1,
        // Heartbeat has its own group, so it is still retried with the rest of presence excluded.
        excluded: [PubNub.Endpoint.Subscribe, PubNub.Endpoint.Presence],
      }),
    });
    client.addListener({ status: (status) => statuses.push(status) });

    utils
      .createNock()
      .persist()
      .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/heartbeat$/)
      .query(true)
      .reply((uri) => {
        heartbeats.push(uri);
        if (failFirstHeartbeat && heartbeats.length === 1) return [500, ''];
        return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
      });
    utils
      .createNock()
      .persist()
      .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/leave$/)
      .query(true)
      .reply(200, '{"status":200,"message":"OK","service":"Presence"}', { 'content-type': 'text/javascript' });
    // Keep the long-poll pending so subscribe errors don't stop the heartbeat loop on their own.
    utils
      .createNock()
      .persist()
      .get(/\/v2\/subscribe\//)
      .query(true)
      .delay(10000)
      .reply(200, '{"t":{"t":"1","r":1},"m":[]}', { 'content-type': 'text/javascript' });
  });

  afterEach(() => client.destroy(true));

  /**
   * Capture heartbeat retry callbacks (2-3s linear delay) while still scheduling them normally.
   */
  async function withRetryCapture(body: (retryCallbacks: Array<() => void>) => Promise<void>) {
    const { setTimeout: scheduleTimeout } = global;
    const retryCallbacks: Array<() => void> = [];

    global.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof callback === 'function' && typeof delay === 'number' && delay >= 2000 && delay < 4000)
        retryCallbacks.push(() => callback(...(args as [])));

      return scheduleTimeout(callback as () => void, delay, ...args);
    }) as typeof setTimeout;

    try {
      await body(retryCallbacks);
    } finally {
      global.setTimeout = scheduleTimeout;
    }
  }

  async function waitForRetry(retryCallbacks: Array<() => void>) {
    const started = Date.now();
    while (retryCallbacks.length === 0) {
      if (Date.now() - started > 2000) throw new Error('Timed out waiting for heartbeat retry');
      await sleep(10);
    }
  }

  const heartbeatStatuses = () => statuses.filter((status) => status.operation === 'PNHeartbeatOperation');
  const networkDownStatuses = () =>
    statuses.filter((status) => status.category === StatusCategory.PNNetworkDownCategory);

  it('should not send the heartbeat retry after unsubscribeAll', async () => {
    await withRetryCapture(async (retryCallbacks) => {
      client.subscribe({ channels: ['retry-channel'] });
      await waitForRetry(retryCallbacks);

      client.unsubscribeAll();
      retryCallbacks[0]();
      await sleep(50);

      expect(heartbeats).to.have.lengthOf(1);
      expect(heartbeatStatuses()).to.have.lengthOf(0);
      expect(networkDownStatuses()).to.have.lengthOf(0);
    });
  });

  const heartbeatChannels = (uri: string) => {
    const match = /\/channel\/([^/]*)\/heartbeat/.exec(uri);
    return match ? decodeURIComponent(match[1]).split(',') : [];
  };

  it('should replace the heartbeat retry with a heartbeat for remaining channels after unsubscribing one of two channels', async () => {
    await withRetryCapture(async (retryCallbacks) => {
      client.subscribe({ channels: ['keep', 'drop'] });
      await waitForRetry(retryCallbacks);

      client.unsubscribe({ channels: ['drop'] });
      retryCallbacks[0]();
      await sleep(50);

      // The cancelled retry is not sent; the replacement heartbeat only announces the remaining channel.
      expect(heartbeats).to.have.lengthOf(2);
      expect(heartbeatChannels(heartbeats[0])).to.have.members(['keep', 'drop']);
      expect(heartbeatChannels(heartbeats[1])).to.deep.equal(['keep']);
      expect(heartbeatStatuses()).to.have.lengthOf(0);
      expect(networkDownStatuses()).to.have.lengthOf(0);
    });
  });

  it('should not send an extra heartbeat after unsubscribing one of two channels when no heartbeat is pending', async () => {
    failFirstHeartbeat = false;
    client.subscribe({ channels: ['keep', 'drop'] });

    const started = Date.now();
    while (heartbeats.length === 0) {
      if (Date.now() - started > 2000) throw new Error('Timed out waiting for heartbeat');
      await sleep(10);
    }
    // Let the successful heartbeat complete so nothing is pending.
    await sleep(50);

    client.unsubscribe({ channels: ['drop'] });
    await sleep(50);

    expect(heartbeats).to.have.lengthOf(1);
    expect(heartbeatStatuses()).to.have.lengthOf(0);
    expect(networkDownStatuses()).to.have.lengthOf(0);
  });

  it('should not send the heartbeat retry after disconnect', async () => {
    await withRetryCapture(async (retryCallbacks) => {
      client.subscribe({ channels: ['retry-channel'] });
      await waitForRetry(retryCallbacks);

      client.disconnect();
      retryCallbacks[0]();
      await sleep(50);

      expect(heartbeats).to.have.lengthOf(1);
      expect(heartbeatStatuses()).to.have.lengthOf(0);
      expect(networkDownStatuses()).to.have.lengthOf(0);
    });
  });

  type HeartbeatCallParameters = { channels?: string[]; channelGroups?: string[] };
  type HeartbeatCall = (parameters: HeartbeatCallParameters, callback: (status: unknown) => void) => void;

  /**
   * Record channels of each heartbeat request the legacy subscription manager makes (including cancelled ones).
   */
  function recordHeartbeatCalls(pubnub: PubNub) {
    const manager = (pubnub as unknown as { subscriptionManager: { heartbeatCall: HeartbeatCall } })
      .subscriptionManager;
    const heartbeatCall = manager.heartbeatCall;
    const calls: string[][] = [];

    manager.heartbeatCall = (parameters, callback) => {
      calls.push(parameters.channels ?? []);
      heartbeatCall(parameters, callback);
    };

    return calls;
  }

  it('should send one replacement heartbeat when several channels are unsubscribed in a row', async () => {
    await withRetryCapture(async (retryCallbacks) => {
      client.subscribe({ channels: ['c1', 'c2', 'c3', 'c4', 'keep'] });
      await waitForRetry(retryCallbacks);
      const calls = recordHeartbeatCalls(client);

      ['c1', 'c2', 'c3', 'c4'].forEach((channel) => client.unsubscribe({ channels: [channel] }));
      retryCallbacks[0]();
      await sleep(50);

      expect(calls).to.deep.equal([['keep']]);
      expect(heartbeats).to.have.lengthOf(2);
      expect(heartbeatChannels(heartbeats[1])).to.deep.equal(['keep']);
    });
  });

  it('should not send the replacement heartbeat when disconnected right after unsubscribe', async () => {
    await withRetryCapture(async (retryCallbacks) => {
      client.subscribe({ channels: ['keep', 'drop'] });
      await waitForRetry(retryCallbacks);
      const calls = recordHeartbeatCalls(client);

      client.unsubscribe({ channels: ['drop'] });
      client.disconnect();
      retryCallbacks[0]();
      await sleep(50);

      expect(calls).to.have.lengthOf(0);
      expect(heartbeats).to.have.lengthOf(1);
    });
  });

  it('should keep a pending heartbeat retry with smart heartbeat when a subscribe response arrives', async () => {
    nock.cleanAll();
    heartbeats = [];
    const smartClient = new PubNub({
      subscribeKey: 'demo',
      publishKey: 'demo',
      userId: 'legacy-smart-heartbeat-user',
      enableEventEngine: false,
      useSmartHeartbeat: true,
      heartbeatInterval: 60,
      retryConfiguration: PubNub.LinearRetryPolicy({
        delay: 2,
        maximumRetry: 1,
        excluded: [PubNub.Endpoint.Subscribe, PubNub.Endpoint.Presence],
      }),
    });
    let longPolls = 0;

    utils
      .createNock()
      .persist()
      .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/heartbeat$/)
      .query(true)
      .reply((uri) => {
        heartbeats.push(uri);
        if (heartbeats.length === 1) return [500, ''];
        return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
      });
    // The first subscribe response arrives while the heartbeat waits for its retry; later long-polls stay pending.
    utils
      .createNock()
      .get(/\/v2\/subscribe\//)
      .query(true)
      .delay(200)
      .reply(200, '{"t":{"t":"1","r":1},"m":[]}', { 'content-type': 'text/javascript' });
    utils
      .createNock()
      .persist()
      .get(/\/v2\/subscribe\//)
      .query(true)
      .delay(10000)
      .reply(() => {
        // Sent once the first subscribe response has been processed (which restarts the smart heartbeat timer).
        longPolls += 1;
        return [200, '{"t":{"t":"2","r":1},"m":[]}', { 'content-type': 'text/javascript' }];
      });

    try {
      await withRetryCapture(async (retryCallbacks) => {
        smartClient.subscribe({ channels: ['room'] });
        // Smart heartbeat doesn't send a heartbeat right away: send the one which then fails and waits for a retry.
        // @ts-expect-error Access internal subscription manager for test purpose.
        smartClient.subscriptionManager.sendHeartbeat();
        await waitForRetry(retryCallbacks);

        const started = Date.now();
        while (longPolls === 0) {
          if (Date.now() - started > 2000) throw new Error('Timed out waiting for subscribe response');
          await sleep(10);
        }

        retryCallbacks[0]();
        await sleep(50);

        expect(heartbeats).to.have.lengthOf(2);
      });
    } finally {
      smartClient.destroy(true);
    }
  });
});
