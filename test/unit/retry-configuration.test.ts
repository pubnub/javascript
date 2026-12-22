/* global describe, it */

import assert from 'assert';

import { Endpoint, RequestRetryPolicy, RetryPolicy } from '../../src/core/components/retry-policy';
import { TransportRequest } from '../../src/core/types/transport-request';
import { TransportResponse } from '../../src/core/types/transport-response';
import PubNub from '../../src/node/index';

describe('retry configuration', () => {
  const basePubNubConfig = {
    subscribeKey: 'demo',
    publishKey: 'demo',
    uuid: 'retry-configuration-test-uuid',
  };
  const serverError: TransportResponse = { url: '', status: 500, headers: {}, body: undefined };

  const request = (path: string) => ({ path }) as TransportRequest;
  const retries = (policy: RequestRetryPolicy, path: string) =>
    policy.shouldRetry(request(path), serverError, undefined, 1);

  it('accepts LinearRetryPolicy with maximumRetry = 1300 (validate + PubNub init)', () => {
    const policy = RetryPolicy.LinearRetryPolicy({ delay: 2, maximumRetry: 1300 });

    assert.doesNotThrow(() => policy.validate());
    assert.strictEqual(policy.maximumRetry, 1300);
    assert.strictEqual(policy.delay, 2);

    assert.doesNotThrow(() => {
      const pubnub = new PubNub({
        ...basePubNubConfig,
        retryConfiguration: policy,
      });
      pubnub.destroy(true);
    });
  });

  it('accepts ExponentialRetryPolicy with maximumRetry = 1300 (validate + PubNub init)', () => {
    const policy = RetryPolicy.ExponentialRetryPolicy({
      minimumDelay: 2,
      maximumDelay: 150,
      maximumRetry: 1300,
    });

    assert.doesNotThrow(() => policy.validate());
    assert.strictEqual(policy.maximumRetry, 1300);
    assert.strictEqual(policy.minimumDelay, 2);
    assert.strictEqual(policy.maximumDelay, 150);

    assert.doesNotThrow(() => {
      const pubnub = new PubNub({
        ...basePubNubConfig,
        retryConfiguration: policy,
      });
      pubnub.destroy(true);
    });
  });

  it('accepts None retry policy from RetryPolicy.None and PubNub.NoneRetryPolicy', () => {
    const fromRetryPolicy = RetryPolicy.None();
    assert.doesNotThrow(() => fromRetryPolicy.validate());
    // @ts-expect-error Intentional access for assertion.
    assert.strictEqual(fromRetryPolicy.shouldRetry(), false);
    // @ts-expect-error Intentional access for assertion.
    assert.strictEqual(fromRetryPolicy.getDelay(), -1);

    const fromPubNub = PubNub.NoneRetryPolicy();
    assert.doesNotThrow(() => fromPubNub.validate());
    // @ts-expect-error Intentional access for assertion.
    assert.strictEqual(fromPubNub.shouldRetry(), false);

    assert.doesNotThrow(() => {
      const pubnub = new PubNub({
        ...basePubNubConfig,
        retryConfiguration: PubNub.NoneRetryPolicy(),
      });
      pubnub.destroy(true);
    });
  });

  describe('presence heartbeat and leave endpoint groups', () => {
    const presencePaths = {
      heartbeat: '/v2/presence/sub-key/demo/channel/ch1,ch2/heartbeat',
      groupsOnlyHeartbeat: '/v2/presence/sub-key/demo/channel/,/heartbeat',
      leave: '/v2/presence/sub-key/demo/channel/ch1/leave',
      groupsOnlyLeave: '/v2/presence/sub-key/demo/channel/,/leave',
      hereNowForLeaveChannel: '/v2/presence/sub-key/demo/channel/leave',
      getStateForLeaveUser: '/v2/presence/sub-key/demo/channel/ch1/uuid/leave',
      setState: '/v2/presence/sub-key/demo/channel/ch1/uuid/user/data',
      getState: '/v2/presence/sub-key/demo/channel/ch1/uuid/user',
      getStateForHeartbeatUser: '/v2/presence/sub-key/demo/channel/ch1/uuid/heartbeat',
      hereNow: '/v2/presence/sub-key/demo/channel/ch1',
      hereNowForHeartbeatChannel: '/v2/presence/sub-key/demo/channel/heartbeat',
      globalHereNow: '/v2/presence/sub-key/demo',
      whereNow: '/v2/presence/sub-key/demo/uuid/user',
    };
    const heartbeatPaths = ['heartbeat', 'groupsOnlyHeartbeat'];
    const leavePaths = ['leave', 'groupsOnlyLeave'];
    const subscribePath = '/v2/subscribe/demo/ch1/0';

    it('retries only heartbeat and leave when Endpoint.Presence is excluded', () => {
      const policy = RetryPolicy.LinearRetryPolicy({ delay: 2, maximumRetry: 3, excluded: [Endpoint.Presence] });

      Object.entries(presencePaths).forEach(([name, path]) => {
        assert.strictEqual(
          retries(policy, path),
          heartbeatPaths.includes(name) || leavePaths.includes(name),
          `unexpected retry decision for ${name}`,
        );
      });
    });

    it('retries every presence call except heartbeat when Endpoint.PresenceHeartbeat is excluded', () => {
      const policy = RetryPolicy.ExponentialRetryPolicy({
        minimumDelay: 2,
        maximumDelay: 10,
        maximumRetry: 3,
        excluded: [Endpoint.PresenceHeartbeat],
      });

      Object.entries(presencePaths).forEach(([name, path]) => {
        assert.strictEqual(
          retries(policy, path),
          !heartbeatPaths.includes(name),
          `unexpected retry decision for ${name}`,
        );
      });
    });

    it('retries every presence call except leave when Endpoint.PresenceLeave is excluded', () => {
      const policy = RetryPolicy.LinearRetryPolicy({ delay: 2, maximumRetry: 3, excluded: [Endpoint.PresenceLeave] });

      Object.entries(presencePaths).forEach(([name, path]) => {
        assert.strictEqual(retries(policy, path), !leavePaths.includes(name), `unexpected retry decision for ${name}`);
      });
    });

    it('default event engine policy retries subscribe, heartbeat and leave only', () => {
      const pubnub = new PubNub({ ...basePubNubConfig, enableEventEngine: true });
      // @ts-expect-error Access the policy installed by `makeConfiguration`.
      const policy: RequestRetryPolicy = pubnub._configuration.retryConfiguration;
      pubnub.destroy(true);

      assert.strictEqual(retries(policy, subscribePath), true);
      Object.entries(presencePaths).forEach(([name, path]) => {
        assert.strictEqual(
          retries(policy, path),
          heartbeatPaths.includes(name) || leavePaths.includes(name),
          `unexpected retry decision for ${name}`,
        );
      });
    });
  });

  describe('endpoint groups', () => {
    // Paths as built by the request classes in `src/core/endpoints`. `publish file` is left out on purpose: it is
    // documented as `Endpoint.MessageSend`, but its `/v1/files/publish-file/` path is matched as `Endpoint.Files`.
    const endpointPaths: Record<Endpoint, string[]> = {
      [Endpoint.Unknown]: [
        '/time/0',
        '/v3/pam/demo/grant',
        '/v2/auth/grant/sub-key/demo',
        '/v1/datasync/subkeys/demo/entities/customer-1',
      ],
      [Endpoint.MessageSend]: ['/publish/demo/demo/0/ch1/0/%22hi%22', '/signal/demo/demo/0/ch1/0/%22hi%22'],
      [Endpoint.Subscribe]: ['/v2/subscribe/demo/ch1/0'],
      [Endpoint.Presence]: [
        '/v2/presence/sub-key/demo/channel/ch1',
        '/v2/presence/sub-key/demo/channel/ch1/uuid/user',
        '/v2/presence/sub-key/demo/channel/ch1/uuid/user/data',
        '/v2/presence/sub-key/demo/uuid/user',
      ],
      [Endpoint.PresenceHeartbeat]: ['/v2/presence/sub-key/demo/channel/ch1/heartbeat'],
      [Endpoint.PresenceLeave]: ['/v2/presence/sub-key/demo/channel/ch1/leave'],
      [Endpoint.Files]: [
        '/v1/files/demo/channels/ch1/files',
        '/v1/files/demo/channels/ch1/files/id/name.txt',
        '/v1/files/demo/channels/ch1/generate-upload-url',
      ],
      [Endpoint.MessageStorage]: [
        '/v2/history/sub-key/demo/channel/ch1',
        '/v3/history/sub-key/demo/channel/ch1',
        '/v3/history-with-actions/sub-key/demo/channel/ch1',
        '/v3/history/sub-key/demo/message-counts/ch1',
      ],
      [Endpoint.ChannelGroups]: [
        '/v1/channel-registration/sub-key/demo/channel-group',
        '/v1/channel-registration/sub-key/demo/channel-group/group1',
        '/v1/channel-registration/sub-key/demo/channel-group/group1/remove',
      ],
      [Endpoint.DevicePushNotifications]: [
        '/v1/push/sub-key/demo/devices/device1',
        '/v2/push/sub-key/demo/devices-apns2/device1',
      ],
      [Endpoint.AppContext]: [
        '/v2/objects/demo/uuids',
        '/v2/objects/demo/uuids/user',
        '/v2/objects/demo/channels',
        '/v2/objects/demo/channels/ch1',
        '/v2/objects/demo/channels/ch1/uuids',
        '/v2/objects/demo/uuids/user/channels',
      ],
      [Endpoint.MessageReactions]: [
        '/v1/message-actions/demo/channel/ch1',
        '/v1/message-actions/demo/channel/ch1/message/17000000000000000',
        '/v1/message-actions/demo/channel/ch1/message/17000000000000000/action/17000000000000001',
      ],
    };
    const endpoints = Object.values(Endpoint);

    const assertRetriedExcept = (policy: RequestRetryPolicy, excluded: Endpoint[]) =>
      endpoints.forEach((endpoint) =>
        endpointPaths[endpoint].forEach((path) =>
          assert.strictEqual(
            retries(policy, path),
            !excluded.includes(endpoint),
            `unexpected retry decision for ${endpoint}: ${path}`,
          ),
        ),
      );

    it('has a request path for every Endpoint value', () => {
      endpoints.forEach((endpoint) => assert.ok(endpointPaths[endpoint]?.length, `no request path for ${endpoint}`));
    });

    endpoints.forEach((endpoint) => {
      it(`stops retries only for ${endpoint} when only it is excluded`, () => {
        const excluded = [endpoint];

        assertRetriedExcept(RetryPolicy.LinearRetryPolicy({ delay: 2, maximumRetry: 3, excluded }), excluded);
        assertRetriedExcept(
          RetryPolicy.ExponentialRetryPolicy({ minimumDelay: 2, maximumDelay: 10, maximumRetry: 3, excluded }),
          excluded,
        );
      });
    });

    it('default event engine policy retries only subscribe, heartbeat, leave and ungrouped requests', () => {
      const pubnub = new PubNub({ ...basePubNubConfig, enableEventEngine: true });
      // @ts-expect-error Access the policy installed by `makeConfiguration`.
      const policy: RequestRetryPolicy = pubnub._configuration.retryConfiguration;
      pubnub.destroy(true);

      const retried = [Endpoint.Unknown, Endpoint.Subscribe, Endpoint.PresenceHeartbeat, Endpoint.PresenceLeave];
      assertRetriedExcept(
        policy,
        endpoints.filter((endpoint) => !retried.includes(endpoint)),
      );
    });
  });

  it('does not retry definitive client-side status codes (404, 409, 412) but retries 500', () => {
    const policy = RetryPolicy.ExponentialRetryPolicy({ minimumDelay: 2, maximumDelay: 150, maximumRetry: 6 });
    // A DataSync conditional write: the path maps to no excluded endpoint group.
    const request = { path: '/v1/datasync/subkeys/demo/entities/customer-1' } as Parameters<
      typeof policy.shouldRetry
    >[0];

    for (const statusCode of [404, 409, 412]) {
      assert.strictEqual(
        policy.shouldRetry(request, undefined, undefined, 1, statusCode),
        false,
        `${statusCode} is not retried`,
      );
    }
    assert.strictEqual(policy.shouldRetry(request, undefined, undefined, 1, 500), true, '500 is retried');
  });
});
