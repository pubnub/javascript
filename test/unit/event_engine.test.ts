import { expect } from 'chai';
import nock from 'nock';

import StatusCategory from '../../src/core/constants/categories';
import { Status, StatusEvent } from '../../src/core/types/api';
import PubNub from '../../src/node/index';
import utils from '../utils';

describe('EventEngine', () => {
  // @ts-expect-error Access event engine core for test purpose.
  let engine: PubNub['eventEngine']['engine'];
  let pubnub: PubNub;
  let stateChanges: { type: string; toState: { label: string } }[] = [];
  let receivedStatuses: (Status | StatusEvent)[] = [];

  before(() => {
    nock.disableNetConnect();
  });

  after(() => {
    nock.enableNetConnect();
  });

  let unsub: () => void;

  beforeEach(() => {
    nock.cleanAll();
    receivedStatuses = [];
    stateChanges = [];

    pubnub = new PubNub({
      subscribeKey: 'demo',
      publishKey: 'demo',
      uuid: 'test-js',
      // @ts-expect-error Force override default value.
      useRequestId: false,
      enableEventEngine: true,
    });

    // @ts-expect-error Access event engine core for test purpose.
    engine = pubnub.eventEngine!._engine;

    unsub = engine.subscribe((_change: Record<string, unknown>) => {
      // FOR DEBUG
      // console.dir(_change);
    });
  });

  afterEach(() => {
    unsub();
    pubnub.destroy(true);
  });

  function forStatus(statusCategory: StatusCategory, timeout?: number) {
    return new Promise<void>((resolve, reject) => {
      let timeoutId: ReturnType<typeof setTimeout>;

      for (const status of receivedStatuses) {
        if (status.category === statusCategory) {
          resolve();
          return;
        }
      }

      pubnub.addListener({
        status: (statusEvent) => {
          if (statusEvent.category === statusCategory) {
            pubnub.removeAllListeners();
            resolve();
          }
        },
      });

      if (timeout) {
        timeoutId = setTimeout(() => {
          pubnub.removeAllListeners();
          reject(new Error(`Timeout occurred while waiting for state ${statusCategory}`));
        }, timeout);
      }
    });
  }

  function forEvent(eventLabel: string, timeout?: number) {
    return new Promise<void>((resolve, reject) => {
      let timeoutId: NodeJS.Timeout | null = null;

      const unsubscribe = engine.subscribe((change: { type: string; event: { type: string } }) => {
        if (change.type === 'eventReceived' && change.event.type === eventLabel) {
          if (timeoutId) clearTimeout(timeoutId);
          unsubscribe();
          resolve();
        }
      });

      if (timeout) {
        timeoutId = setTimeout(() => {
          unsubscribe();
          reject(new Error(`Timeout occurred while waiting for state ${eventLabel}`));
        }, timeout);
      }
    });
  }

  function forState(stateLabel: string, timeout?: number) {
    return new Promise<void>((resolve, reject) => {
      let timeoutId: NodeJS.Timeout | null = null;

      for (const change of stateChanges) {
        if (change.type === 'transitionDone' && change.toState.label === stateLabel) {
          resolve();
          return;
        }
      }

      const unsubscribe = engine.subscribe((change: { type: string; toState: { label: string } }) => {
        if (change.type === 'transitionDone' && change.toState.label === stateLabel) {
          if (timeoutId) clearTimeout(timeoutId);
          unsubscribe();
          resolve();
        }
      });

      if (timeout) {
        timeoutId = setTimeout(() => {
          unsubscribe();
          reject(new Error(`Timeout occured while waiting for state ${stateLabel}`));
        }, timeout);
      }
    });
  }

  function forInvocation(invocationLabel: string, timeout?: number) {
    return new Promise<void>((resolve, reject) => {
      let timeoutId: NodeJS.Timeout | null = null;

      const unsubscribe = engine.subscribe((change: { type: string; invocation: { type: string } }) => {
        if (change.type === 'invocationDispatched' && change.invocation.type === invocationLabel) {
          if (timeoutId) clearTimeout(timeoutId);
          unsubscribe();
          resolve();
        }
      });

      if (timeout) {
        timeoutId = setTimeout(() => {
          unsubscribe();
          reject(new Error(`Timeout occured while waiting for invocation ${invocationLabel}`));
        }, timeout);
      }
    });
  }

  it('should work correctly', async () => {
    utils.createPresenceMockScopes({ subKey: 'demo', presenceType: 'heartbeat', requests: [{ channels: ['test'] }] });
    utils.createPresenceMockScopes({ subKey: 'demo', presenceType: 'leave', requests: [{ channels: ['test'] }] });
    utils.createSubscribeMockScopes({
      subKey: 'demo',
      pnsdk: `PubNub-JS-Nodejs/${pubnub.getVersion()}`,
      userId: 'test-js',
      eventEngine: true,
      requests: [
        { channels: ['test'], messages: [] },
        { channels: ['test'], messages: [], replyDelay: 500 },
      ],
    });
    engine.subscribe((change: { type: string; toState: { label: string } }) => stateChanges.push(change));

    pubnub.subscribe({ channels: ['test'] });

    await forEvent('HANDSHAKE_SUCCESS', 1000);

    pubnub.unsubscribe({ channels: ['test'] });

    await forState('UNSUBSCRIBED', 1000);
  });

  it('should work correctly', async () => {
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'heartbeat',
      requests: [{ channels: ['test'] }, { channels: ['test', 'test1'] }],
    });
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: ['test', 'test1'] }],
    });
    utils.createSubscribeMockScopes({
      subKey: 'demo',
      pnsdk: `PubNub-JS-Nodejs/${pubnub.getVersion()}`,
      userId: 'test-js',
      eventEngine: true,
      requests: [
        { channels: ['test'], messages: [] },
        { channels: ['test', 'test1'], messages: [] },
        { channels: ['test', 'test1'], messages: [], replyDelay: 500 },
      ],
    });
    engine.subscribe((change: { type: string; toState: { label: string } }) => stateChanges.push(change));
    pubnub.addListener({ status: (statusEvent) => receivedStatuses.push(statusEvent) });

    pubnub.subscribe({ channels: ['test'] });

    await forEvent('HANDSHAKE_SUCCESS', 1000);

    pubnub.subscribe({ channels: ['test1'] });

    await forStatus(StatusCategory.PNSubscriptionChangedCategory);

    pubnub.unsubscribe({ channels: ['test', 'test1'] });

    await forState('UNSUBSCRIBED', 1000);
  });

  it('should not trigger state transition when subscribing to already subscribed channels', async () => {
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'heartbeat',
      requests: [{ channels: ['ch1'] }],
    });
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: ['ch1'] }],
    });
    utils.createSubscribeMockScopes({
      subKey: 'demo',
      pnsdk: `PubNub-JS-Nodejs/${pubnub.getVersion()}`,
      userId: 'test-js',
      eventEngine: true,
      requests: [
        { channels: ['ch1'], messages: [] },
        { channels: ['ch1'], messages: [], replyDelay: 500 }, // Long poll with shorter delay
      ],
    });

    let subscriptionChangeTransitionCount = 0;
    let subscriptionChangedCount = 0;

    engine.subscribe((change: { type: string; toState: { label: string }; event?: { type: string } }) => {
      if (change.type === 'transitionDone' && change.event?.type === 'SUBSCRIPTION_CHANGED') {
        subscriptionChangeTransitionCount++;
        stateChanges.push(change);
      }
    });

    pubnub.addListener({
      status: (statusEvent) => {
        receivedStatuses.push(statusEvent);
        if (statusEvent.category === StatusCategory.PNSubscriptionChangedCategory) {
          subscriptionChangedCount++;
        }
      },
    });

    // First subscribe to 'ch1'
    pubnub.subscribe({ channels: ['ch1'] });

    await forState('RECEIVING', 1000);

    const subscriptionChangeTransitionsBeforeResubscribe = subscriptionChangeTransitionCount;

    // Subscribe to 'ch1' again (already subscribed)
    pubnub.subscribe({ channels: ['ch1'] });

    // Wait a bit to ensure no state transition occurs
    await new Promise((resolve) => setTimeout(resolve, 200));

    // Verify no additional subscriptionChange state transition occurred
    if (subscriptionChangeTransitionCount !== subscriptionChangeTransitionsBeforeResubscribe) {
      throw new Error(
        `Expected no subscriptionChange transition, but got ${subscriptionChangeTransitionCount - subscriptionChangeTransitionsBeforeResubscribe} transitions`,
      );
    }

    // Verify SubscriptionChanged event was emitted for the re-subscribe
    if (subscriptionChangedCount < 1) {
      throw new Error(
        `Expected at least 1 SubscriptionChanged event from re-subscribe, but got ${subscriptionChangedCount}`,
      );
    }

    // Verify we're still in RECEIVING state (long poll not aborted)
    if (engine.currentState?.label !== 'RECEIVING') {
      throw new Error(`Expected state to be RECEIVING, but got ${engine.currentState?.label}`);
    }

    // Test passed! Clean up (let afterEach handle full cleanup)
    pubnub.unsubscribe({ channels: ['ch1'] });
  });

  it('should trigger state transition when subscribing to new channel alongside existing channel', async () => {
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'heartbeat',
      requests: [{ channels: ['ch1'] }, { channels: ['ch1', 'ch2'] }],
    });
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: ['ch1', 'ch2'] }],
    });
    utils.createSubscribeMockScopes({
      subKey: 'demo',
      pnsdk: `PubNub-JS-Nodejs/${pubnub.getVersion()}`,
      userId: 'test-js',
      eventEngine: true,
      requests: [
        { channels: ['ch1'], messages: [] },
        { channels: ['ch1', 'ch2'], messages: [] },
        { channels: ['ch1', 'ch2'], messages: [], replyDelay: 1000 },
      ],
    });

    let receivingStateCount = 0;

    engine.subscribe((change: { type: string; toState: { label: string } }) => {
      if (change.type === 'transitionDone' && change.toState.label === 'RECEIVING') {
        receivingStateCount++;
      }
      stateChanges.push(change);
    });

    pubnub.addListener({ status: (statusEvent) => receivedStatuses.push(statusEvent) });

    // First subscribe to 'ch1'
    pubnub.subscribe({ channels: ['ch1'] });

    await forState('RECEIVING', 1000);

    // Subscribe to 'ch2' (new channel) - should trigger state transition
    pubnub.subscribe({ channels: ['ch2'] });

    await forStatus(StatusCategory.PNSubscriptionChangedCategory, 1000);

    // Verify state transition occurred (should have at least 2 RECEIVING states)
    if (receivingStateCount < 2) {
      throw new Error(`Expected at least 2 RECEIVING state transitions, but got ${receivingStateCount}`);
    }

    // Clean up
    pubnub.unsubscribe({ channels: ['ch1', 'ch2'] });
    await forState('UNSUBSCRIBED', 1000);
  });

  describe('reconnect after the first connection has failed', () => {
    const savedTimetoken = '17000000000000000';
    const latestTimetoken = '17999999999999999';
    let requestedTimetokens: string[];
    let longPollStarted: Promise<void>;

    /** Fail the given number of subscribe requests. Then answer a handshake, and hold a long-poll. */
    const mockSubscribe = (failures: number) => {
      longPollStarted = new Promise((resolve) => {
        utils
          .createNock()
          .persist()
          .get(/^\/v2\/subscribe\/demo\//)
          .query(true)
          .reply((uri, _body, respond) => {
            const timetoken = new URL(uri, 'https://ps.pndsn.com').searchParams.get('tt') ?? '0';
            requestedTimetokens.push(timetoken);

            if (requestedTimetokens.length <= failures) respond(null, [500, {}]);
            else if (timetoken === '0') respond(null, [200, { t: { t: latestTimetoken, r: 1 }, m: [] }]);
            else resolve();
          });
      });
    };

    /** Do what fails to connect, and wait until the client has reported it. */
    const failToConnect = (connect: () => void) =>
      new Promise<void>((resolve) => {
        const listener = {
          status: ({ category }: Status | StatusEvent) => {
            if (category !== StatusCategory.PNConnectionErrorCategory) return;
            pubnub.removeListener(listener);
            resolve();
          },
        };
        pubnub.addListener(listener);
        connect();
      });

    beforeEach(() => {
      requestedTimetokens = [];
      utils
        .createNock()
        .persist()
        .get(/^\/v2\/presence\/sub-key\/demo\//)
        .query(true)
        .reply(200, {});

      pubnub.destroy(true);
      pubnub = new PubNub({
        subscribeKey: 'demo',
        publishKey: 'demo',
        userId: 'test-js',
        enableEventEngine: true,
        retryConfiguration: PubNub.NoneRetryPolicy(),
      });
      pubnub.addListener({ status: (statusEvent) => receivedStatuses.push(statusEvent) });
    });

    it('should catch up from the timetoken given to subscribe', async () => {
      mockSubscribe(1);
      await failToConnect(() => pubnub.subscribe({ channels: ['test'], timetoken: savedTimetoken }));

      pubnub.reconnect();
      await longPollStarted;

      expect(requestedTimetokens).to.deep.equal(['0', '0', savedTimetoken]);
      expect(receivedStatuses.map(({ category }) => category)).to.deep.equal([
        StatusCategory.PNConnectionErrorCategory,
        StatusCategory.PNConnectedCategory,
      ]);
    });

    it('should keep the timetoken given to subscribe when only a region is provided', async () => {
      mockSubscribe(1);
      await failToConnect(() => pubnub.subscribe({ channels: ['test'], timetoken: savedTimetoken }));

      pubnub.reconnect({ region: 5 });
      await longPollStarted;

      expect(requestedTimetokens).to.deep.equal(['0', '0', savedTimetoken]);
    });

    it('should keep the timetoken given to subscribe when reconnect fails too', async () => {
      mockSubscribe(2);
      await failToConnect(() => pubnub.subscribe({ channels: ['test'], timetoken: savedTimetoken }));
      await failToConnect(() => pubnub.reconnect());

      pubnub.reconnect();
      await longPollStarted;

      expect(requestedTimetokens).to.deep.equal(['0', '0', '0', savedTimetoken]);
    });

    it('should catch up from the timetoken given to reconnect', async () => {
      const providedTimetoken = '17111111111111111';
      mockSubscribe(1);
      await failToConnect(() => pubnub.subscribe({ channels: ['test'], timetoken: savedTimetoken }));

      pubnub.reconnect({ timetoken: providedTimetoken });
      await longPollStarted;

      expect(requestedTimetokens).to.deep.equal(['0', '0', providedTimetoken]);
    });

    it('should catch up from the timetoken given to subscribe when a channel is added instead', async () => {
      mockSubscribe(1);
      await failToConnect(() => pubnub.subscribe({ channels: ['test'], timetoken: savedTimetoken }));

      pubnub.subscribe({ channels: ['test1'] });
      await longPollStarted;

      expect(requestedTimetokens).to.deep.equal(['0', '0', savedTimetoken]);
    });

    it('should start from the latest messages when no timetoken was given', async () => {
      mockSubscribe(1);
      await failToConnect(() => pubnub.subscribe({ channels: ['test'] }));

      pubnub.reconnect();
      await longPollStarted;

      expect(requestedTimetokens).to.deep.equal(['0', '0', latestTimetoken]);
    });
  });

  // TODO: retry with configuration
  // it('should retry correctly', async () => {
  //   utils.createNock().get('/v2/subscribe/demo/test/0').query(true).reply(200, '{"t":{"t":"12345","r":1}, "m": []}');
  //   utils.createNock().get('/v2/subscribe/demo/test/0').query(true).reply(500, '{"error": true}');

  //   pubnub.subscribe({ channels: ['test'] });

  //   await forState('RECEIVE_RECONNECTING', 1000);
  // });
});
