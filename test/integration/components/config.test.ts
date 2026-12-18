/* global describe, it */
/* eslint no-console: 0, object-shorthand: 0 */

import assert from 'assert';
import sinon from 'sinon';
import PubNub from '../../../src/node/index';
import { PrivateClientConfiguration } from '../../../src/core/interfaces/configuration';

describe('components/config', () => {
  describe('AuthKey parameter', () => {
    it('get/set', () => {
      const pubnub = new PubNub({
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        authKey: 'authKey1',
        userId: 'myUUID',
      });
      assert.equal(pubnub.getAuthKey(), 'authKey1');
      pubnub.setAuthKey('authKey2');
      assert.equal(pubnub.getAuthKey(), 'authKey2');
    });
  });

  describe('uuid Parameter', () => {
    it('throws when not provided value', () => {
      const config = {
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        authKey: 'authKey1',
      };
      assert.throws(() => {
        new PubNub(config);
      });
    });

    it('get/set', () => {
      const pubnub = new PubNub({
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        uuid: 'uuid1',
      });
      assert.equal(pubnub.getUUID(), 'uuid1');
      pubnub.setUUID('uuid2');
      assert.equal(pubnub.getUUID(), 'uuid2');
    });

    it('get/set userId', () => {
      const pubnub = new PubNub({
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        userId: 'userId1',
      });
      assert.equal(pubnub.getUserId(), 'userId1');
      pubnub.setUserId('userId2');
      assert.equal(pubnub.getUserId(), 'userId2');
    });

    it('throws when both userId and uuid are provided', () => {
      const config = { subscribeKey: 'demo', publishKey: 'demo', uuid: 'myUuid', userId: 'myUserId' };

      assert.throws(() => {
        new PubNub(config);
      });
    });

    it('throws when invalid value provided', () => {
      const config = {
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        uuid: ' ',
      };
      assert.throws(() => {
        new PubNub(config);
      });
    });

    it('setUUID throws while trying to set invalid uuid', () => {
      const pubnub = new PubNub({
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        uuid: 'myUUID',
      });
      assert.throws(() => {
        pubnub.setUUID(' ');
      });
    });

    it('heartbeatInterval not set if presenceTimeout not set', () => {
      const pubnub = new PubNub({
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        uuid: 'myUUID',
      });
      assert.equal((pubnub.configuration as PrivateClientConfiguration).getPresenceTimeout(), 300);
      assert.equal((pubnub.configuration as PrivateClientConfiguration).getHeartbeatInterval(), undefined);
    });

    it('heartbeatInterval is set by formula when presenceTimeout is set', () => {
      const pubnub = new PubNub({
        subscribeKey: 'mySubKey',
        publishKey: 'myPublishKey',
        presenceTimeout: 30,
        uuid: 'myUUID',
      });
      assert.equal((pubnub.configuration as PrivateClientConfiguration).getPresenceTimeout(), 30);
      assert.equal((pubnub.configuration as PrivateClientConfiguration).getHeartbeatInterval(), 30 / 2 - 1);
    });

    describe('explicit heartbeatInterval with presenceTimeout', () => {
      let warnStub: sinon.SinonStub;

      beforeEach(() => {
        warnStub = sinon.stub(console, 'warn');
      });

      afterEach(() => {
        warnStub.restore();
      });

      const create = (configuration: { presenceTimeout?: number; heartbeatInterval?: number }) =>
        new PubNub({ subscribeKey: 'mySubKey', publishKey: 'myPublishKey', userId: 'myUUID', ...configuration })
          .configuration as PrivateClientConfiguration;

      it('keeps the explicit heartbeatInterval', () => {
        const configuration = create({ presenceTimeout: 30, heartbeatInterval: 5 });
        assert.equal(configuration.getPresenceTimeout(), 30);
        assert.equal(configuration.getHeartbeatInterval(), 5);
        assert(warnStub.notCalled);
      });

      it('keeps an explicit heartbeatInterval of 0', () => {
        const configuration = create({ presenceTimeout: 30, heartbeatInterval: 0 });
        assert.equal(configuration.getHeartbeatInterval(), 0);
        assert(warnStub.notCalled);
      });

      it('does not warn about heartbeatInterval at exactly two thirds of presenceTimeout', () => {
        const configuration = create({ presenceTimeout: 30, heartbeatInterval: 20 });
        assert.equal(configuration.getHeartbeatInterval(), 20);
        assert(warnStub.notCalled);
      });

      it('keeps but warns about heartbeatInterval above two thirds of presenceTimeout', () => {
        const configuration = create({ presenceTimeout: 30, heartbeatInterval: 25 });
        assert.equal(configuration.getHeartbeatInterval(), 25);
        assert(warnStub.calledOnce);
        assert.equal(
          warnStub.firstCall.args[0],
          'WARNING: Heartbeat interval (25 seconds) is above the recommended value of two thirds of presence timeout ' +
            '(20 seconds for presence timeout of 30 seconds). A delayed or failed heartbeat may cause a presence ' +
            'timeout.',
        );
      });

      it('warns against the default presenceTimeout when only heartbeatInterval is set', () => {
        const configuration = create({ heartbeatInterval: 250 });
        assert.equal(configuration.getPresenceTimeout(), 300);
        assert.equal(configuration.getHeartbeatInterval(), 250);
        assert(warnStub.calledOnce);
      });

      it('does not warn for the derived heartbeatInterval', () => {
        const configuration = create({ presenceTimeout: 30 });
        assert.equal(configuration.getHeartbeatInterval(), 14);
        assert(warnStub.notCalled);
      });
    });
  });
});
