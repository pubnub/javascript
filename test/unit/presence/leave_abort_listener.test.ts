import nock from 'nock';
import { expect } from 'chai';

import { AbortSignal } from '../../../src/core/components/abort_signal';
import StatusCategory from '../../../src/core/constants/categories';
import { Status } from '../../../src/core/types/api';
import PubNub from '../../../src/node/index';
import utils from '../../utils';

/**
 * `makeUnsubscribe` subscribes to the provided abort signal and must detach from it once the `leave` request completes,
 * whatever the outcome.
 */
describe('leave abort signal listener', () => {
  let pubnub: PubNub;

  before(() => {
    nock.disableNetConnect();
  });

  after(() => {
    nock.enableNetConnect();
  });

  beforeEach(() => {
    nock.cleanAll();
    pubnub = new PubNub({
      subscribeKey: 'mySubKey',
      publishKey: 'myPublishKey',
      uuid: 'myUUID',
      // @ts-expect-error Force override default value.
      useRequestId: false,
      autoNetworkDetection: false,
    });
  });

  afterEach(() => {
    pubnub.destroy(true);
    nock.cleanAll();
  });

  const listenersCount = (signal: AbortSignal) => (signal as unknown as { listeners: Set<unknown> }).listeners.size;

  const leave = (abortSignal: AbortSignal) =>
    new Promise<Status>((resolve) => {
      // @ts-expect-error Access internal method for test purpose.
      pubnub.makeUnsubscribe({ channels: ['ch1'], abortSignal, retry: false }, (status: Status) => resolve(status));
    });

  const leaveScope = () => utils.createNock().get('/v2/presence/sub-key/mySubKey/channel/ch1/leave').query(true);

  it('should detach from abort signal after successful leave', async () => {
    const scope = leaveScope().reply(200, '{"status":200,"message":"OK","action":"leave","service":"Presence"}', {
      'content-type': 'text/javascript',
    });
    const abortSignal = new AbortSignal();

    const status = await leave(abortSignal);

    expect(status.error).to.equal(false);
    expect(scope.isDone()).to.equal(true);
    expect(listenersCount(abortSignal)).to.equal(0);
  });

  it('should detach from abort signal after leave failed with service error', async () => {
    const scope = leaveScope().reply(500, '{"status":500,"message":"Internal Server Error","error":true}', {
      'content-type': 'text/javascript',
    });
    const abortSignal = new AbortSignal();

    const status = await leave(abortSignal);

    expect(status.error).to.equal(true);
    expect(status.statusCode).to.equal(500);
    expect(scope.isDone()).to.equal(true);
    expect(listenersCount(abortSignal)).to.equal(0);
  });

  it('should detach from abort signal after leave failed with network error', async () => {
    const scope = leaveScope().replyWithError({ code: 'ECONNREFUSED', message: 'connection refused' });
    const abortSignal = new AbortSignal();

    const status = await leave(abortSignal);

    expect(status.error).to.equal(true);
    expect(scope.isDone()).to.equal(true);
    expect(listenersCount(abortSignal)).to.equal(0);
  });

  it('should detach from abort signal after leave cancelled', async () => {
    leaveScope().delay(1000).reply(200, '{"status":200,"message":"OK","action":"leave","service":"Presence"}', {
      'content-type': 'text/javascript',
    });
    const abortSignal = new AbortSignal();

    const pending = leave(abortSignal);
    expect(listenersCount(abortSignal)).to.equal(1);
    abortSignal.abort();
    const status = await pending;

    expect(status.error).to.equal(true);
    expect(status.category).to.equal(StatusCategory.PNCancelledCategory);
    expect(listenersCount(abortSignal)).to.equal(0);
  });
});
