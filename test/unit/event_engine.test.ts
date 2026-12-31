import { expect } from 'chai';
import nock from 'nock';
import sinon from 'sinon';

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

  describe('subscription change while a long-poll response is being processed', () => {
    const connectedAt = '17000000000000100';
    let published: { channel: string; timetoken: string; message: string }[];
    let receivedMessages: unknown[];
    let whileProcessingResponse: (() => void) | undefined;
    /** Resolves when a long-poll has nothing to deliver, so everything before it has been processed. */
    let caughtUp: Promise<void>;

    beforeEach(() => {
      receivedMessages = [];

      let resolveCaughtUp: () => void;
      caughtUp = new Promise((resolve) => (resolveCaughtUp = resolve));

      utils
        .createNock()
        .get(/^\/v2\/presence\/.*\/heartbeat$/)
        .query(true)
        .reply(200, {})
        .persist();
      // Respond like the service: with messages published on the requested channels after the requested timetoken.
      utils
        .createNock()
        .get(/^\/v2\/subscribe\//)
        .query(true)
        .reply(200, (uri) => {
          const url = new URL(uri, 'https://ps.pndsn.com');
          const channels = url.pathname.split('/')[4].split(',');
          const timetoken = url.searchParams.get('tt');
          // Only the handshake has no timetoken.
          if (!timetoken) return { t: { t: connectedAt, r: 1 }, m: [] };

          const messages = published.filter((m) => channels.includes(m.channel) && m.timetoken > timetoken);
          if (messages.length === 0) {
            resolveCaughtUp();
            return new Promise(() => {});
          }

          return {
            t: { t: messages[messages.length - 1].timetoken, r: 1 },
            m: messages.map((m) => ({
              a: '3',
              f: 0,
              p: { t: m.timetoken, r: 1 },
              k: 'demo',
              c: m.channel,
              d: m.message,
            })),
          };
        })
        .persist();

      // Messages are decrypted after the response arrived and before the event engine learns about it.
      const cryptoModule = PubNub.CryptoModule.aesCbcCryptoModule({ cipherKey: 'test' });
      sinon.stub(cryptoModule, 'decrypt').callsFake((data) => {
        const action = whileProcessingResponse;
        whileProcessingResponse = undefined;
        action?.();
        return data;
      });

      pubnub.destroy(true);
      pubnub = new PubNub({ subscribeKey: 'demo', publishKey: 'demo', userId: 'test-js', cryptoModule });
      pubnub.addListener({ message: ({ message }) => receivedMessages.push(message) });
    });

    it('should catch up from the timetoken passed when subscribing', async () => {
      published = [
        { channel: 'test1', timetoken: '17000000000000050', message: 'missed' },
        { channel: 'test', timetoken: '17000000000000200', message: 'being processed' },
      ];
      whileProcessingResponse = () =>
        pubnub.channel('test1').subscription().subscribe({ timetoken: '17000000000000000' });

      pubnub.subscribe({ channels: ['test'] });
      await caughtUp;

      expect(receivedMessages).to.deep.equal(['missed', 'being processed']);
    });

    it('should not lose or repeat messages when channels change', async () => {
      published = [
        { channel: 'test1', timetoken: '17000000000000150', message: 'on the added channel' },
        { channel: 'test', timetoken: '17000000000000200', message: 'being processed' },
      ];
      whileProcessingResponse = () => pubnub.subscribe({ channels: ['test1'] });

      pubnub.subscribe({ channels: ['test'] });
      await caughtUp;

      expect(receivedMessages).to.deep.equal(['on the added channel', 'being processed']);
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
