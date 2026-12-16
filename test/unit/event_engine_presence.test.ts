import nock from 'nock';
import { expect } from 'chai';

import PubNub from '../../src/node/index';
import utils from '../utils';

describe('EventEngine', () => {
  // @ts-expect-error Access event engine core for test purpose.
  let engine: PubNub['presenceEventEngine']['engine'];
  let pubnub: PubNub;
  let receivedEvents: { type: string; event: { type: string } }[] = [];
  let stateChanges: { type: string; toState: { label: string } }[] = [];

  before(() => {
    nock.disableNetConnect();
  });

  after(() => {
    nock.enableNetConnect();
  });

  let unsub: () => void;

  beforeEach(() => {
    nock.cleanAll();
    receivedEvents = [];
    stateChanges = [];

    pubnub = new PubNub({
      subscribeKey: 'demo',
      publishKey: 'demo',
      uuid: 'test-js',
      enableEventEngine: true,
      heartbeatInterval: 1,
      // logVerbosity: true,
    });

    // @ts-expect-error Access event engine core for test purpose.
    engine = pubnub.presenceEventEngine._engine;

    unsub = engine.subscribe((_change: Record<string, unknown>) => {
      // FOR DEBUG
      // console.dir(change);
    });
  });

  afterEach(() => {
    unsub();
    // Properly destroy PubNub instance to prevent open handles
    pubnub.destroy(true);
  });

  function forEvent(eventLabel: string, timeout?: number) {
    return new Promise<void>((resolve, reject) => {
      let timeoutId: NodeJS.Timeout | null = null;

      for (const change of receivedEvents) {
        if (change.type === 'eventReceived' && change.event.type === eventLabel) {
          resolve();
          return;
        }
      }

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
          reject(new Error(`Timeout occured while waiting for event ${eventLabel}`));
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

  it('presence event_engine should work correctly', async () => {
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: ['test'] }],
    });
    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/test/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' });

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['test'] });

    await forEvent('JOINED', 1000);

    await forState('HEARTBEATING', 1000);

    await forEvent('HEARTBEAT_SUCCESS', 1000);

    await forState('HEARTBEAT_COOLDOWN', 1000);

    // @ts-expect-error Intentional access to the private interface.
    pubnub.leaveAll();

    await forEvent('LEFT_ALL', 2000);
  });

  it('should properly manage channel tracking during subscribe/unsubscribe sequence to prevent stale heartbeat requests', async () => {
    // This test verifies the fix for the issue where unsubscribing from channels
    // doesn't remove them from heartbeat requests when using Event Engine
    // Scenario: subscribe(a) -> subscribe(b) -> unsubscribe(b) -> subscribe(c)
    // Expected: presence engine should only track [a,c], not [a,b,c]

    // Mock heartbeat requests (we'll verify state, not HTTP requests)
    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/a/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/a,b/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/a,c/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    // Mock leave request for channel 'b'
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: ['b'] }],
    });

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Access internal state for verification
    const presenceEngine = pubnub.presenceEventEngine;
    expect(presenceEngine).to.not.be.undefined;

    // Step 1: Subscribe to channel 'a'
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['a'] });

    await forEvent('JOINED', 1000);

    // Verify presence engine internal state after joining 'a'
    expect(presenceEngine!.channels).to.deep.equal(['a']);

    // Step 2: Subscribe to channel 'b' (now should have [a, b])
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['b'] });

    await forEvent('JOINED', 1000);

    // Verify presence engine internal state after joining 'b'
    expect(presenceEngine!.channels).to.deep.equal(['a', 'b']);

    // Step 3: Unsubscribe from channel 'b'
    // @ts-expect-error Intentional access to the private interface.
    pubnub.leave({ channels: ['b'] });

    await forEvent('LEFT', 1000);

    // CRITICAL VERIFICATION: After unsubscribing from 'b',
    // the presence engine should only track channel 'a'
    // This test verifies the fix is working
    expect(presenceEngine?.channels).to.deep.equal(['a']);

    // Step 4: Subscribe to channel 'c'
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['c'] });

    await forEvent('JOINED', 1000);

    // FINAL VERIFICATION: Presence engine should only track channels [a, c]
    // This verifies the fix prevents stale channel 'b' from being tracked
    expect(presenceEngine?.channels).to.deep.equal(['a', 'c']);

    // Verify that channel 'b' is NOT in the tracked channels
    expect(presenceEngine?.channels).to.not.include('b');
  });

  it('should handle channel group unsubscribe correctly in presence engine', async () => {
    // Test the same fix but for channel groups
    // Scenario: subscribe(group1) -> subscribe(group2) -> unsubscribe(group2) -> subscribe(group3)
    // Expected: presence engine should only track [group1, group3], not [group1, group2, group3]

    // Mock heartbeat requests for channel groups (we'll verify state, not HTTP requests)
    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/,/heartbeat')
      .query((query) => query['channel-group'] === 'group1')
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/,/heartbeat')
      .query((query) => query['channel-group'] === 'group1,group2')
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/,/heartbeat')
      .query((query) => query['channel-group'] === 'group1,group3')
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    // Mock leave request for group2
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ groups: ['group2'] }],
    });

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Access internal state for verification
    const presenceEngine = pubnub.presenceEventEngine;

    // Step 1: Subscribe to group1
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ groups: ['group1'] });

    await forEvent('JOINED', 1000);

    // Verify presence engine internal state after joining group1
    expect(presenceEngine?.groups).to.deep.equal(['group1']);

    // Step 2: Subscribe to group2
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ groups: ['group2'] });

    await forEvent('JOINED', 1000);

    // Verify presence engine internal state after joining group2
    expect(presenceEngine?.groups).to.deep.equal(['group1', 'group2']);

    // Step 3: Unsubscribe from group2
    // @ts-expect-error Intentional access to the private interface.
    pubnub.leave({ groups: ['group2'] });

    await forEvent('LEFT', 1000);

    // CRITICAL VERIFICATION: After unsubscribing from group2,
    // the presence engine should only track group1
    // This test verifies the fix is working for channel groups
    expect(presenceEngine?.groups).to.deep.equal(['group1']);

    // Step 4: Subscribe to group3
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ groups: ['group3'] });

    await forEvent('JOINED', 1000);

    // FINAL VERIFICATION: Presence engine should only track groups [group1, group3]
    // This verifies the fix prevents stale group 'group2' from being tracked
    expect(presenceEngine?.groups).to.deep.equal(['group1', 'group3']);

    // Verify that group2 is NOT in the tracked groups
    expect(presenceEngine?.groups).to.not.include('group2');
  });

  it('should properly reset all channel tracking when calling leaveAll', async () => {
    // This test verifies that leaveAll properly resets internal channel and group tracking
    // Scenario: subscribe(a,b) -> subscribe(groups: [g1,g2]) -> leaveAll -> verify empty tracking

    // Mock heartbeat requests
    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/a,b/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/a,b/heartbeat')
      .query((query) => query['channel-group'] === 'group1,group2')
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    // Mock leaveAll request
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: [], groups: [] }], // leaveAll sends empty arrays
    });

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Access internal state for verification
    const presenceEngine = pubnub.presenceEventEngine;

    // Step 1: Subscribe to channels 'a' and 'b'
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['a', 'b'] });

    await forEvent('JOINED', 1000);

    // Verify presence engine has both channels
    expect(presenceEngine?.channels).to.deep.equal(['a', 'b']);

    // Step 2: Subscribe to channel groups 'group1' and 'group2'
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ groups: ['group1', 'group2'] });

    await forEvent('JOINED', 1000);

    // Verify presence engine has both channels and groups
    expect(presenceEngine?.channels).to.deep.equal(['a', 'b']);
    expect(presenceEngine?.groups).to.deep.equal(['group1', 'group2']);

    // Step 3: Call leaveAll
    // @ts-expect-error Intentional access to the private interface.
    pubnub.leaveAll();

    await forEvent('LEFT_ALL', 1000);

    // CRITICAL VERIFICATION: After leaveAll, both channels and groups should be empty
    // This test verifies the leaveAll fix is working
    expect(presenceEngine?.channels).to.deep.equal([]);
    expect(presenceEngine?.groups).to.deep.equal([]);

    // Double-check that no channels or groups remain tracked
    expect(presenceEngine?.channels).to.have.lengthOf(0);
    expect(presenceEngine?.groups).to.have.lengthOf(0);
  });

  it('should properly clear presence state for all channels and groups when calling leaveAll', async () => {
    // This test verifies that leaveAll clears presence state for all tracked channels/groups
    // and that subsequent operations start with clean state

    // Mock heartbeat requests
    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/test1,test2/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    // Mock leaveAll request
    utils.createPresenceMockScopes({
      subKey: 'demo',
      presenceType: 'leave',
      requests: [{ channels: [], groups: [] }],
    });

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Access internal state for verification
    const presenceEngine = pubnub.presenceEventEngine;

    // Step 1: Join channels with presence state
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['test1', 'test2'] });

    await forEvent('JOINED', 1000);

    // Simulate presence state being set (this would normally happen through heartbeat responses)
    if (presenceEngine?.dependencies.presenceState) {
      presenceEngine.dependencies.presenceState['test1'] = { mood: 'happy' };
      presenceEngine.dependencies.presenceState['test2'] = { mood: 'excited' };
    }

    // Verify initial state
    expect(presenceEngine?.channels).to.deep.equal(['test1', 'test2']);
    expect(presenceEngine?.dependencies.presenceState?.['test1']).to.deep.equal({ mood: 'happy' });
    expect(presenceEngine?.dependencies.presenceState?.['test2']).to.deep.equal({ mood: 'excited' });

    // Step 2: Call leaveAll
    // @ts-expect-error Intentional access to the private interface.
    pubnub.leaveAll();

    await forEvent('LEFT_ALL', 1000);

    // CRITICAL VERIFICATION: After leaveAll, presence state should be cleared
    expect(presenceEngine?.channels).to.deep.equal([]);
    expect(presenceEngine?.dependencies?.presenceState?.['test1']).to.be.undefined;
    expect(presenceEngine?.dependencies.presenceState?.['test2']).to.be.undefined;
  });

  it('should handle leaveAll correctly when called with offline flag', async () => {
    // This test verifies that leaveAll(true) properly handles offline scenarios
    // and still resets internal tracking even when offline

    // Mock heartbeat requests
    utils
      .createNock()
      .get('/v2/presence/sub-key/demo/channel/offline-test/heartbeat')
      .query(true)
      .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
      .persist();

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Access internal state for verification
    const presenceEngine = pubnub.presenceEventEngine;

    // Step 1: Join a channel
    // @ts-expect-error Intentional access to the private interface.
    pubnub.join({ channels: ['offline-test'] });

    await forEvent('JOINED', 1000);

    // Verify initial state
    expect(presenceEngine?.channels).to.deep.equal(['offline-test']);

    // Step 2: Call leaveAll with offline=true (simulating network disconnection)
    // @ts-expect-error Intentional access to the private interface.
    pubnub.leaveAll(true);

    await forEvent('LEFT_ALL', 1000);

    // CRITICAL VERIFICATION: Even when offline, leaveAll should reset tracking
    expect(presenceEngine?.channels).to.deep.equal([]);
    expect(presenceEngine?.groups).to.deep.equal([]);
  });

  it('should handle leaveAll when no channels or groups are tracked', async () => {
    // This test verifies that leaveAll behaves correctly when called with empty tracking
    // (edge case that should not cause errors)

    engine.subscribe(
      (change: { type: string; event: { type: string } } | { type: string; toState: { label: string } }) =>
        'toState' in change ? stateChanges.push(change) : receivedEvents.push(change),
    );

    // @ts-expect-error Access internal state for verification
    const presenceEngine = pubnub.presenceEventEngine;

    // Verify initial empty state
    expect(presenceEngine?.channels).to.deep.equal([]);
    expect(presenceEngine?.groups).to.deep.equal([]);

    // Call leaveAll on empty state (should not cause errors)
    // @ts-expect-error Intentional access to the private interface.
    pubnub.leaveAll();

    await forEvent('LEFT_ALL', 1000);

    // Verify state remains empty (no side effects)
    expect(presenceEngine?.channels).to.deep.equal([]);
    expect(presenceEngine?.groups).to.deep.equal([]);
  });

  describe('heartbeat delay timer', () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    it('should cancel the pending heartbeat delay timer when destroyed', async () => {
      utils
        .createNock()
        .get('/v2/presence/sub-key/demo/channel/test/heartbeat')
        .query(true)
        .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' })
        .persist();

      // Unique delay identifies the heartbeat delay timer among other timers.
      const heartbeatDelay = 7000;
      pubnub.setHeartbeatInterval(heartbeatDelay / 1000);

      const { setTimeout: scheduleTimeout, clearTimeout: cancelTimeout } = global;
      const delayTimers: unknown[] = [];
      const cancelledTimers = new Set<unknown>();
      global.setTimeout = ((callback: () => void, delay?: number, ...args: unknown[]) => {
        const timer = scheduleTimeout(callback, delay, ...args);
        if (delay === heartbeatDelay) delayTimers.push(timer);
        return timer;
      }) as typeof setTimeout;
      global.clearTimeout = ((timer: unknown) => {
        cancelledTimers.add(timer);
        cancelTimeout(timer as NodeJS.Timeout);
      }) as typeof clearTimeout;

      try {
        // @ts-expect-error Intentional access to the private interface.
        pubnub.join({ channels: ['test'] });

        await forState('HEARTBEAT_COOLDOWN', 1000);
        expect(delayTimers).to.have.lengthOf(1);

        pubnub.destroy(true);
        // `AbortSignal` notifies listeners inside `abort()`, so the delay timer is cleared before
        // `destroy()` returns. Yield once so a missed cancel would still be observable.
        await sleep(50);

        expect(cancelledTimers.has(delayTimers[0])).to.equal(true);
      } finally {
        global.setTimeout = scheduleTimeout;
        global.clearTimeout = cancelTimeout;
      }
    });

    it('should not send heartbeats after destroy', async () => {
      let heartbeats = 0;
      utils
        .createNock()
        .get('/v2/presence/sub-key/demo/channel/test/heartbeat')
        .query(true)
        .reply(() => {
          heartbeats++;
          return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
        })
        .persist();

      // @ts-expect-error Intentional access to the private interface.
      pubnub.join({ channels: ['test'] });

      await forState('HEARTBEAT_COOLDOWN', 1000);
      pubnub.destroy(true);
      const heartbeatsAtDestroy = heartbeats;

      await sleep(1500);

      expect(heartbeats).to.equal(heartbeatsAtDestroy);
    });

    it('should stop the heartbeat loop when heartbeat interval is reset to zero', async () => {
      let heartbeats = 0;
      utils
        .createNock()
        .get('/v2/presence/sub-key/demo/channel/test/heartbeat')
        .query(true)
        .reply(() => {
          heartbeats++;
          return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
        })
        .persist();

      // @ts-expect-error Intentional access to the private interface.
      pubnub.join({ channels: ['test'] });

      await forState('HEARTBEAT_COOLDOWN', 1000);
      pubnub.setHeartbeatInterval(0);
      const heartbeatsAtReset = heartbeats;

      // At most one heartbeat already scheduled with the previous interval is expected after the reset.
      await sleep(2500);

      expect(heartbeats - heartbeatsAtReset).to.be.at.most(1);
    });
  });

  describe('heartbeat retry', () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    function retryingClient() {
      return new PubNub({
        subscribeKey: 'demo',
        publishKey: 'demo',
        userId: 'heartbeat-retry-user',
        enableEventEngine: true,
        heartbeatInterval: 60,
        retryConfiguration: PubNub.LinearRetryPolicy({
          delay: 2,
          maximumRetry: 1,
          excluded: [
            PubNub.Endpoint.MessageSend,
            PubNub.Endpoint.Subscribe,
            // Heartbeat has its own group, so it is still retried with the rest of presence excluded.
            PubNub.Endpoint.Presence,
            PubNub.Endpoint.Files,
            PubNub.Endpoint.MessageStorage,
            PubNub.Endpoint.ChannelGroups,
            PubNub.Endpoint.DevicePushNotifications,
            PubNub.Endpoint.AppContext,
            PubNub.Endpoint.MessageReactions,
          ],
        }),
      });
    }

    function mockHeartbeatTraffic() {
      const paths: string[] = [];
      let heartbeats = 0;

      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/heartbeat$/)
        .query(true)
        .reply((uri) => {
          heartbeats += 1;
          paths.push(uri);
          if (heartbeats === 1) return [500, ''];
          return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
        });

      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/leave$/)
        .query(true)
        .reply(200, '{"status":200,"message":"OK","service":"Presence"}', { 'content-type': 'text/javascript' });

      return { paths, count: () => heartbeats };
    }

    function presenceState(client: PubNub): string | undefined {
      // @ts-expect-error Access internal state for verification
      return client.presenceEventEngine?._engine.currentState?.label;
    }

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

    /**
     * Run `body` with retry delays (2-4s) shortened to a few milliseconds.
     */
    async function withFastRetries(body: () => Promise<void>) {
      const { setTimeout: scheduleTimeout } = global;

      global.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
        const fast = typeof delay === 'number' && delay >= 2000 && delay < 4000;
        return scheduleTimeout(callback as () => void, fast ? 10 : delay, ...args);
      }) as typeof setTimeout;

      try {
        await body();
      } finally {
        global.setTimeout = scheduleTimeout;
      }
    }

    async function waitFor(condition: () => boolean, description: string) {
      const started = Date.now();
      while (!condition()) {
        if (Date.now() - started > 2000) throw new Error(`Timed out waiting for ${description}`);
        await sleep(10);
      }
    }

    function defaultPolicyClient() {
      return new PubNub({
        subscribeKey: 'demo',
        publishKey: 'demo',
        userId: 'heartbeat-retry-user',
        enableEventEngine: true,
        heartbeatInterval: 60,
      });
    }

    /**
     * Heartbeat and `leave` fail while `offline()` is `true`.
     */
    function mockLeaveTraffic(offline: () => boolean) {
      const leaves: string[] = [];
      const heartbeats: string[] = [];

      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/heartbeat$/)
        .query(true)
        .reply((uri) => {
          heartbeats.push(decodeURIComponent(uri));
          if (offline()) return [500, ''];
          return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
        });
      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/leave$/)
        .query(true)
        .reply((uri) => {
          leaves.push(decodeURIComponent(uri));
          if (offline()) return [500, ''];
          return [200, '{"status":200,"message":"OK","service":"Presence"}', { 'content-type': 'text/javascript' }];
        });
      // Keep the long-poll pending: subscribe traffic is not what is being tested.
      utils
        .createNock()
        .persist()
        .get(/\/v2\/subscribe\//)
        .query(true)
        .delay(10000)
        .reply(200, '{"t":{"t":"1","r":1},"m":[]}', { 'content-type': 'text/javascript' });

      const leavesFor = (channels: string) => leaves.filter((uri) => uri.includes(`/channel/${channels}/leave`));
      const heartbeatsFor = (channels: string) =>
        heartbeats.filter((uri) => uri.includes(`/channel/${channels}/heartbeat`));

      return { leaves, heartbeats, leavesFor, heartbeatsFor };
    }

    function presenceEngine(client: PubNub) {
      // @ts-expect-error Access internal presence event engine for test purpose.
      return client.presenceEventEngine as {
        join: (parameters: { channels?: string[]; groups?: string[] }) => void;
        leave: (parameters: { channels?: string[]; groups?: string[] }) => void;
        _engine: { subscribe: (listener: (change: { type: string; toState?: { label: string } }) => void) => void };
      };
    }

    it('should retry a failed heartbeat under the default policy without entering HEARTBEAT_FAILED', async () => {
      const client = defaultPolicyClient();
      const traffic = mockHeartbeatTraffic();
      const states: string[] = [];
      presenceEngine(client)._engine.subscribe((change) => {
        if (change.type === 'transitionDone' && change.toState) states.push(change.toState.label);
      });

      try {
        await withFastRetries(async () => {
          presenceEngine(client).join({ channels: ['retry-channel'] });
          await waitFor(() => traffic.count() === 2, 'heartbeat retry');
          await sleep(20);

          expect(states).to.not.include('HEARTBEAT_FAILED');
          expect(presenceState(client)).to.equal('HEARTBEAT_COOLDOWN');
        });
      } finally {
        client.destroy(true);
      }
    });

    it('should retry a failed leave under the default policy', async () => {
      const client = defaultPolicyClient();
      let heartbeats = 0;
      let leaves = 0;

      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/heartbeat$/)
        .query(true)
        .reply(() => {
          heartbeats += 1;
          return [200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' }];
        });
      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/leave$/)
        .query(true)
        .reply(() => {
          leaves += 1;
          if (leaves === 1) return [500, ''];
          return [200, '{"status":200,"message":"OK","service":"Presence"}', { 'content-type': 'text/javascript' }];
        });

      try {
        await withFastRetries(async () => {
          presenceEngine(client).join({ channels: ['retry-channel'] });
          await waitFor(() => heartbeats === 1, 'first heartbeat');

          presenceEngine(client).leave({ channels: ['retry-channel'] });
          await waitFor(() => leaves === 2, 'leave retry');
          await sleep(100);

          expect(leaves).to.equal(2);
        });
      } finally {
        client.destroy(true);
      }
    });

    it('should not retry a failed leave when Endpoint.PresenceLeave is excluded', async () => {
      const client = new PubNub({
        subscribeKey: 'demo',
        publishKey: 'demo',
        userId: 'heartbeat-retry-user',
        enableEventEngine: true,
        heartbeatInterval: 60,
        retryConfiguration: PubNub.LinearRetryPolicy({
          delay: 2,
          maximumRetry: 2,
          excluded: [PubNub.Endpoint.PresenceLeave],
        }),
      });
      let leaves = 0;

      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/heartbeat$/)
        .query(true)
        .reply(200, '{"message":"OK", "service":"Presence"}', { 'content-type': 'text/javascript' });
      utils
        .createNock()
        .persist()
        .get(/\/v2\/presence\/sub-key\/demo\/channel\/.+\/leave$/)
        .query(true)
        .reply(() => {
          leaves += 1;
          return [500, ''];
        });

      try {
        await withFastRetries(async () => {
          presenceEngine(client).join({ channels: ['retry-channel'] });
          presenceEngine(client).leave({ channels: ['retry-channel'] });
          await waitFor(() => leaves === 1, 'leave');
          await sleep(100);

          expect(leaves).to.equal(1);
        });
      } finally {
        client.destroy(true);
      }
    });

    it('should not send another heartbeat when unsubscribeAll runs during a retry', async () => {
      const client = retryingClient();
      const traffic = mockHeartbeatTraffic();

      try {
        await withRetryCapture(async (retryCallbacks) => {
          client.subscribe({ channels: ['retry-channel'] });
          await waitForRetry(retryCallbacks);

          client.unsubscribeAll();
          retryCallbacks[0]();
          await sleep(50);

          expect(traffic.count()).to.equal(1);
          expect(presenceState(client)).to.equal('HEARTBEAT_INACTIVE');
        });
      } finally {
        client.destroy(true);
      }
    });

    it('should not send another heartbeat when unsubscribe runs during a retry', async () => {
      const client = retryingClient();
      const traffic = mockHeartbeatTraffic();

      try {
        await withRetryCapture(async (retryCallbacks) => {
          client.subscribe({ channels: ['retry-channel'] });
          await waitForRetry(retryCallbacks);

          client.unsubscribe({ channels: ['retry-channel'] });
          retryCallbacks[0]();
          await sleep(50);

          expect(traffic.count()).to.equal(1);
        });
      } finally {
        client.destroy(true);
      }
    });

    it('should not send the retried heartbeat when unsubscribing one of two channels', async () => {
      const client = retryingClient();
      const traffic = mockHeartbeatTraffic();

      try {
        await withRetryCapture(async (retryCallbacks) => {
          client.subscribe({ channels: ['keep', 'drop'] });
          await waitForRetry(retryCallbacks);

          client.unsubscribe({ channels: ['drop'] });
          retryCallbacks[0]();
          await sleep(50);

          const retried = traffic.paths.filter((path) => path.includes('keep,drop') || path.includes('keep%2Cdrop'));
          const remaining = traffic.paths.filter((path) => /\/channel\/keep\/heartbeat/.test(path));

          expect(retried).to.have.lengthOf(1);
          expect(remaining).to.have.lengthOf(1);
          expect(traffic.paths).to.have.lengthOf(2);
        });
      } finally {
        client.destroy(true);
      }
    });

    /**
     * A `leave` that is waiting for a retry must not reach the service after a newer heartbeat announced presence on
     * the same channels (user subscribed again while the leave was failing).
     */
    describe('leave retry superseded by a newer heartbeat', () => {
      /**
       * Client which retries `leave` and `heartbeat` (subscribe is excluded so the hanging long-poll stays quiet).
       */
      function leaveRetryingClient() {
        return new PubNub({
          subscribeKey: 'demo',
          publishKey: 'demo',
          userId: 'leave-retry-user',
          enableEventEngine: true,
          heartbeatInterval: 60,
          retryConfiguration: PubNub.LinearRetryPolicy({
            delay: 2,
            maximumRetry: 2,
            excluded: [PubNub.Endpoint.Subscribe, PubNub.Endpoint.MessageSend],
          }),
        });
      }

      it('should not send a retried leave for a channel subscribed again', async () => {
        const client = leaveRetryingClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['room'] });
            await waitFor(() => traffic.heartbeatsFor('room').length === 1, 'initial heartbeat');

            offline = true;
            client.unsubscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);
            expect(traffic.leavesFor('room')).to.have.lengthOf(1);

            // Subscribed again while the leave waits for its retry. The new heartbeat succeeds (network is back), so
            // there is no heartbeat in flight anymore when the leave retry timer fires.
            offline = false;
            client.subscribe({ channels: ['room'] });
            await waitFor(() => traffic.heartbeatsFor('room').length === 2, 'heartbeat after resubscribe');

            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            expect(traffic.leavesFor('room')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should not send a retried leave when the newer heartbeat is retried too', async () => {
        const client = leaveRetryingClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['room'] });
            await waitFor(() => traffic.heartbeatsFor('room').length === 1, 'initial heartbeat');

            // Network outage: `leave` fails and waits for a retry, then the user subscribes again (still offline),
            // so the new heartbeat fails and waits for a retry as well.
            offline = true;
            client.unsubscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);
            client.subscribe({ channels: ['room'] });
            await waitFor(() => retryCallbacks.length === 2, 'heartbeat retry');
            expect(traffic.leavesFor('room')).to.have.lengthOf(1);
            expect(traffic.heartbeatsFor('room')).to.have.lengthOf(2);

            // Network is back: both retry timers fire, the leave first.
            offline = false;
            retryCallbacks.forEach((retry) => retry());
            await waitFor(() => traffic.heartbeatsFor('room').length === 3, 'heartbeat retry request');
            await sleep(50);

            expect(traffic.leavesFor('room')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should still send leave for channels which were not subscribed again', async () => {
        const client = leaveRetryingClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['keep', 'drop'] });
            await waitFor(() => traffic.heartbeats.length === 1, 'initial heartbeat');

            offline = true;
            client.unsubscribe({ channels: ['keep', 'drop'] });
            await waitForRetry(retryCallbacks);
            expect(traffic.leavesFor('drop,keep')).to.have.lengthOf(1);

            offline = false;
            client.subscribe({ channels: ['keep'] });
            await waitFor(() => traffic.heartbeatsFor('keep').length === 1, 'heartbeat after resubscribe');
            await waitFor(() => traffic.leavesFor('drop').length === 1, 'leave for the remaining channel');

            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            // The original `drop,keep` leave is not retried, and `keep` never gets a leave.
            expect(traffic.leavesFor('drop,keep')).to.have.lengthOf(1);
            expect(traffic.leavesFor('keep')).to.have.lengthOf(0);
            expect(traffic.leavesFor('drop')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should retry leave when a newer heartbeat does not overlap it', async () => {
        const client = leaveRetryingClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['stay', 'room'] });
            await waitFor(() => traffic.heartbeats.length === 1, 'initial heartbeat');

            offline = true;
            client.unsubscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);

            offline = false;
            client.subscribe({ channels: ['other'] });
            await waitFor(() => traffic.heartbeatsFor('stay,other').length === 1, 'heartbeat after subscribe');

            retryCallbacks.forEach((retry) => retry());
            await waitFor(() => traffic.leavesFor('room').length === 2, 'leave retry');
          });
        } finally {
          client.destroy(true);
        }
      });
    });

    describe('default setup without heartbeatInterval', () => {
      /**
       * Client with the default retry policy and no `heartbeatInterval`: presence isn't managed by the presence event
       * engine, and the default retry policy retries heartbeat and `leave`.
       */
      function defaultSetupClient() {
        const client = new PubNub({
          subscribeKey: 'demo',
          publishKey: 'demo',
          userId: 'default-setup-user',
          enableEventEngine: true,
        });
        // @ts-expect-error Access internal presence event engine for test purpose.
        expect(client.presenceEventEngine).to.equal(undefined);

        return client;
      }

      it('should not send a retried leave for a channel subscribed again', async () => {
        const client = defaultSetupClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['room'] });
            await waitFor(() => traffic.heartbeatsFor('room').length === 1, 'join heartbeat');

            offline = true;
            client.unsubscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);
            expect(traffic.leavesFor('room')).to.have.lengthOf(1);

            offline = false;
            client.subscribe({ channels: ['room'] });
            await waitFor(() => traffic.heartbeatsFor('room').length === 2, 'join heartbeat after resubscribe');

            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            expect(traffic.leavesFor('room')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should still send leave for channels which were not subscribed again', async () => {
        const client = defaultSetupClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['keep', 'drop'] });
            await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');

            offline = true;
            client.unsubscribe({ channels: ['keep', 'drop'] });
            await waitForRetry(retryCallbacks);
            expect(traffic.leavesFor('drop,keep')).to.have.lengthOf(1);

            offline = false;
            client.subscribe({ channels: ['keep'] });
            await waitFor(() => traffic.leavesFor('drop').length === 1, 'leave for the remaining channel');

            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            expect(traffic.leavesFor('drop,keep')).to.have.lengthOf(1);
            expect(traffic.leavesFor('keep')).to.have.lengthOf(0);
            expect(traffic.leavesFor('drop')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should retry leave when a newer join does not overlap it', async () => {
        const client = defaultSetupClient();
        let offline = false;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['stay', 'room'] });
            await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');

            offline = true;
            client.unsubscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);

            offline = false;
            client.subscribe({ channels: ['other'] });
            await waitFor(() => traffic.heartbeatsFor('stay,other').length === 1, 'join heartbeat after subscribe');

            retryCallbacks.forEach((retry) => retry());
            await waitFor(() => traffic.leavesFor('room').length === 2, 'leave retry');
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should not send a retried join heartbeat after unsubscribe', async () => {
        const client = defaultSetupClient();
        let offline = true;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);
            expect(traffic.heartbeatsFor('room')).to.have.lengthOf(1);

            offline = false;
            client.unsubscribe({ channels: ['room'] });
            await waitFor(() => traffic.leavesFor('room').length === 1, 'leave');

            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            expect(traffic.heartbeatsFor('room')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should replace a retried join heartbeat with one for the channels still subscribed', async () => {
        const client = defaultSetupClient();
        let offline = true;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['keep', 'drop'] });
            await waitForRetry(retryCallbacks);
            expect(traffic.heartbeatsFor('keep,drop')).to.have.lengthOf(1);

            offline = false;
            client.unsubscribe({ channels: ['drop'] });
            await waitFor(() => traffic.heartbeatsFor('keep').length === 1, 'heartbeat for the remaining channel');

            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            expect(traffic.heartbeatsFor('keep,drop')).to.have.lengthOf(1);
            expect(traffic.heartbeatsFor('keep')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      it('should not send a retried join heartbeat after disconnect', async () => {
        const client = defaultSetupClient();
        let offline = true;
        const traffic = mockLeaveTraffic(() => offline);

        try {
          await withRetryCapture(async (retryCallbacks) => {
            client.subscribe({ channels: ['room'] });
            await waitForRetry(retryCallbacks);

            offline = false;
            client.disconnect();
            retryCallbacks.forEach((retry) => retry());
            await sleep(50);

            expect(traffic.heartbeatsFor('room')).to.have.lengthOf(1);
          });
        } finally {
          client.destroy(true);
        }
      });

      /**
       * Channel groups from the `channel-group` query parameter of a recorded request.
       */
      const channelGroupsOf = (uri: string) =>
        new URL(uri, 'https://ps.pndsn.com').searchParams.get('channel-group')?.split(',') ?? [];

      it('should send leave for subscribed channel groups on disconnect', async () => {
        const client = defaultSetupClient();
        const traffic = mockLeaveTraffic(() => false);

        try {
          client.subscribe({ channels: ['room'], channelGroups: ['team'] });
          await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');

          client.disconnect();
          await waitFor(() => traffic.leaves.length === 1, 'leave');

          expect(traffic.leavesFor('room')).to.have.lengthOf(1);
          expect(channelGroupsOf(traffic.leaves[0])).to.deep.equal(['team']);
        } finally {
          client.destroy(true);
        }
      });

      it('should send leave on disconnect when only channel groups are subscribed', async () => {
        const client = defaultSetupClient();
        const traffic = mockLeaveTraffic(() => false);

        try {
          client.subscribe({ channelGroups: ['team'] });
          await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');

          client.disconnect();
          await waitFor(() => traffic.leaves.length === 1, 'leave');

          expect(traffic.leavesFor(',')).to.have.lengthOf(1);
          expect(channelGroupsOf(traffic.leaves[0])).to.deep.equal(['team']);
        } finally {
          client.destroy(true);
        }
      });

      it('should announce presence for subscribed channel groups on reconnect', async () => {
        const client = defaultSetupClient();
        const traffic = mockLeaveTraffic(() => false);

        try {
          client.subscribe({ channels: ['room'], channelGroups: ['team'] });
          await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');
          client.disconnect();

          client.reconnect();
          await waitFor(() => traffic.heartbeats.length === 2, 'heartbeat on reconnect');

          expect(traffic.heartbeatsFor('room')).to.have.lengthOf(2);
          expect(channelGroupsOf(traffic.heartbeats[1])).to.deep.equal(['team']);
        } finally {
          client.destroy(true);
        }
      });

      it('should announce presence on reconnect when only channel groups are subscribed', async () => {
        const client = defaultSetupClient();
        const traffic = mockLeaveTraffic(() => false);

        try {
          client.subscribe({ channelGroups: ['team'] });
          await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');
          client.disconnect();

          client.reconnect();
          await waitFor(() => traffic.heartbeats.length === 2, 'heartbeat on reconnect');

          expect(channelGroupsOf(traffic.heartbeats[1])).to.deep.equal(['team']);
        } finally {
          client.destroy(true);
        }
      });
    });

    describe('leave on destroy', () => {
      const setups: Array<{ name: string; client: () => PubNub }> = [
        {
          name: 'default setup',
          client: () =>
            new PubNub({ subscribeKey: 'demo', publishKey: 'demo', userId: 'destroy-user', enableEventEngine: true }),
        },
        {
          name: 'presence event engine',
          client: () =>
            new PubNub({
              subscribeKey: 'demo',
              publishKey: 'demo',
              userId: 'destroy-user',
              enableEventEngine: true,
              heartbeatInterval: 60,
              retryConfiguration: PubNub.LinearRetryPolicy({
                delay: 2,
                maximumRetry: 2,
                excluded: [PubNub.Endpoint.Subscribe, PubNub.Endpoint.MessageSend],
              }),
            }),
        },
      ];

      setups.forEach((setup) => {
        describe(setup.name, () => {
          it('should send leave once without retries', async () => {
            const client = setup.client();
            let offline = false;
            const traffic = mockLeaveTraffic(() => offline);

            try {
              await withRetryCapture(async (retryCallbacks) => {
                client.subscribe({ channels: ['room'] });
                await waitFor(() => traffic.heartbeatsFor('room').length === 1, 'join heartbeat');

                offline = true;
                client.destroy();
                await waitFor(() => traffic.leavesFor('room').length === 1, 'leave');
                await sleep(50);

                expect(retryCallbacks).to.have.lengthOf(0);
                expect(traffic.leavesFor('room')).to.have.lengthOf(1);
              });
            } finally {
              client.destroy(true);
            }
          });

          it('should send a leave which waits for a retry once more without retries', async () => {
            const client = setup.client();
            let offline = false;
            const traffic = mockLeaveTraffic(() => offline);

            try {
              await withRetryCapture(async (retryCallbacks) => {
                client.subscribe({ channels: ['left', 'room'] });
                await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');

                offline = true;
                client.unsubscribe({ channels: ['left'] });
                await waitForRetry(retryCallbacks);
                // With the presence event engine, the heartbeat for `room` fails too and waits for a retry.
                await sleep(50);
                const retriesBeforeDestroy = retryCallbacks.length;
                const heartbeatsBeforeDestroy = traffic.heartbeats.length;

                client.destroy();
                await waitFor(() => traffic.leavesFor('left').length === 2, 'leave sent once more');
                await waitFor(() => traffic.leavesFor('room').length === 1, 'leave on destroy');
                await sleep(50);

                // Leaves sent on destroy failed without scheduling a retry, and earlier retries have been cancelled.
                expect(retryCallbacks).to.have.lengthOf(retriesBeforeDestroy);
                offline = false;
                retryCallbacks.forEach((retry) => retry());
                await sleep(50);

                expect(traffic.leavesFor('left')).to.have.lengthOf(2);
                expect(traffic.leavesFor('room')).to.have.lengthOf(1);
                expect(traffic.heartbeats).to.have.lengthOf(heartbeatsBeforeDestroy);
              });
            } finally {
              client.destroy(true);
            }
          });

          it('should keep retrying a pending leave when destroyed while offline', async () => {
            const client = setup.client();
            let offline = false;
            const traffic = mockLeaveTraffic(() => offline);

            try {
              await withRetryCapture(async (retryCallbacks) => {
                client.subscribe({ channels: ['left', 'room'] });
                await waitFor(() => traffic.heartbeats.length === 1, 'join heartbeat');

                offline = true;
                client.unsubscribe({ channels: ['left'] });
                await waitForRetry(retryCallbacks);

                client.destroy(true);
                offline = false;
                retryCallbacks.forEach((retry) => retry());
                await waitFor(() => traffic.leavesFor('left').length === 2, 'leave retry');
              });
            } finally {
              client.destroy(true);
            }
          });

          it('should retry leave again once presence is announced after destroy', async () => {
            const client = setup.client();
            let offline = false;
            const traffic = mockLeaveTraffic(() => offline);

            try {
              await withRetryCapture(async (retryCallbacks) => {
                client.subscribe({ channels: ['room'] });
                await waitFor(() => traffic.heartbeatsFor('room').length === 1, 'join heartbeat');
                client.destroy();
                await waitFor(() => traffic.leavesFor('room').length === 1, 'leave on destroy');

                client.subscribe({ channels: ['room'] });
                await waitFor(() => traffic.heartbeatsFor('room').length === 2, 'join heartbeat after destroy');

                offline = true;
                client.unsubscribe({ channels: ['room'] });
                await waitForRetry(retryCallbacks);
                expect(traffic.leavesFor('room')).to.have.lengthOf(2);
              });
            } finally {
              client.destroy(true);
            }
          });
        });
      });
    });
  });
});
