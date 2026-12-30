import { createHmac } from 'crypto';
import { performance } from 'perf_hooks';
import { expect } from 'chai';
import sinon from 'sinon';
import nock from 'nock';

import { RequestRetryPolicy } from '../../src/core/components/retry-policy';
import PubNub from '../../src/node/index';
import utils from '../utils';

/**
 * Retried requests on a client with a `secretKey`.
 *
 * The service is modelled locally: it computes the signature of every request it receives on its own (not with
 * the SDK's signer) and answers 403 when the received `signature` differs. Otherwise it gives the scripted answer.
 */
describe('signed request retry', () => {
  const SUBSCRIBE_KEY = 'mySubscribeKey';
  const PUBLISH_KEY = 'myPublishKey';
  const SECRET_KEY = 'mySecretKey';
  const ORIGIN = 'https://ps.pndsn.com';

  const HERE_NOW_PATH = `/v2/presence/sub-key/${SUBSCRIBE_KEY}/channel/ch1`;
  const HISTORY_PATH = `/v3/history/sub-key/${SUBSCRIBE_KEY}/channel/ch1`;
  const GRANT_PATH = `/v3/pam/${SUBSCRIBE_KEY}/grant`;
  const SUBSCRIBE_PATH = `/v2/subscribe/${SUBSCRIBE_KEY}/ch1/0`;
  const HEARTBEAT_PATH = `/v2/presence/sub-key/${SUBSCRIBE_KEY}/channel/ch1/heartbeat`;
  const LEAVE_PATH = `/v2/presence/sub-key/${SUBSCRIBE_KEY}/channel/ch1/leave`;

  type ClientConfiguration = ConstructorParameters<typeof PubNub>[0];
  type Reply = [number, Record<string, unknown>] | [number, Record<string, unknown>, Record<string, string>];
  type StatusLike = { category?: string; operation?: string; error?: unknown; statusCode?: number };
  type Attempt = {
    method: string;
    path: string;
    query: Record<string, string>;
    /** Every `signature` value found in the query string. */
    signatures: string[];
    body?: string;
    /** Whether received `signature` equals the one the service computes for this request. */
    verified: boolean;
    /** Second (Unix time) at which the mock received the request. */
    receivedAtSecond: number;
    /** Monotonic time (ms) at which the mock received the request. */
    receivedAt: number;
  };

  const JS_HEADERS = { 'content-type': 'text/javascript' };
  const OK = {
    hereNow: (): Reply => [
      200,
      { status: 200, message: 'OK', uuids: [], occupancy: 0, service: 'Presence' },
      JS_HEADERS,
    ],
    fetchMessages: (): Reply => [200, { status: 200, error: false, error_message: '', channels: {} }, JS_HEADERS],
    grantToken: (): Reply => [
      200,
      { status: 200, data: { message: 'Success', token: 'tok' }, service: 'Access Manager' },
      JS_HEADERS,
    ],
    subscribe: (): Reply => [200, { t: { t: '17000000000000000', r: 1 }, m: [] }, JS_HEADERS],
    heartbeat: (): Reply => [200, { status: 200, message: 'OK', service: 'Presence' }, JS_HEADERS],
  };
  const unavailable = (): Reply => [503, { status: 503, error: true, message: 'Service Unavailable' }];
  const forbidden = (): Reply => [403, { status: 403, error: true, message: 'Forbidden', service: 'Access Manager' }];

  let pubnub: PubNub | undefined;
  let attempts: Attempt[];
  let clock: sinon.SinonFakeTimers | undefined;

  before(() => nock.disableNetConnect());
  after(() => nock.enableNetConnect());

  beforeEach(() => {
    nock.cleanAll();
    attempts = [];
  });

  afterEach(() => {
    if (pubnub) pubnub.destroy(true);
    pubnub = undefined;
    nock.abortPendingRequests();
    nock.cleanAll();
    if (clock) clock.restore();
    clock = undefined;
    sinon.restore();
  });

  // region Service model

  /** Percent-encode a value the way the signed text expects it (own implementation, not the SDK's). */
  const percentEncode = (value: string) =>
    encodeURIComponent(value).replace(/[!~*'()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

  /** Signature the service computes for a received request. */
  const expectedSignature = (method: string, path: string, query: Record<string, string>, body?: string) => {
    const signedMethod = path.startsWith('/publish') ? 'GET' : method;
    const signedQuery = Object.keys(query)
      .filter((key) => key !== 'signature')
      .sort()
      .map((key) => `${key}=${percentEncode(query[key])}`)
      .join('&');
    const signedBody = body !== undefined && ['POST', 'PATCH', 'PUT'].includes(signedMethod) ? body : '';
    const signedText = `${signedMethod}\n${PUBLISH_KEY}\n${path}\n${signedQuery}\n${signedBody}`;
    const digest = createHmac('sha256', SECRET_KEY).update(signedText).digest('base64');

    return `v2.${digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  };

  const record = (method: string, uri: string, body: nock.Body): Attempt => {
    const url = new URL(uri, ORIGIN);
    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => (query[key] = value));
    const text = body === undefined || body === '' ? undefined : typeof body === 'string' ? body : JSON.stringify(body);

    const attempt: Attempt = {
      method,
      path: url.pathname,
      query,
      signatures: url.searchParams.getAll('signature'),
      body: text,
      verified: query.signature === expectedSignature(method, url.pathname, query, text),
      receivedAtSecond: Math.floor(Date.now() / 1000),
      receivedAt: performance.now(),
    };
    attempts.push(attempt);

    return attempt;
  };

  /**
   * Reply function of the service model.
   *
   * @param answers - Scripted answers for accepted requests, in order; the last one is repeated.
   * @param options - `signed: false` for a client without a `secretKey` (no signature check); `onRequest` is
   * called for every received request before it is answered.
   */
  const service = (
    answers: Reply[],
    options: { signed?: boolean; onRequest?: (attempt: Attempt, index: number) => void } = {},
  ) => {
    const queue = [...answers];
    let received = 0;

    return function (this: nock.ReplyFnContext, uri: string, body: nock.Body): Reply {
      const attempt = record(this.req.method, uri, body);
      received += 1;
      if (options.onRequest) options.onRequest(attempt, received);
      if (options.signed !== false && !attempt.verified) return forbidden();

      return queue.length > 1 ? queue.shift()! : queue[0];
    };
  };

  const mockGet = (path: string, reply: ReturnType<typeof service>) =>
    utils.createNock().persist().get(path).query(true).reply(reply);
  const mockPost = (path: string, reply: ReturnType<typeof service>) =>
    utils.createNock().persist().post(path).query(true).reply(reply);

  /** Subscribe mocks in the order they are used; the last one keeps the following long poll pending. */
  const mockSubscribe = (reply: ReturnType<typeof service>, immediateAnswers: number) => {
    for (let index = 0; index < immediateAnswers; index += 1)
      utils.createNock().get(SUBSCRIBE_PATH).query(true).reply(reply);
    utils.createNock().persist().get(SUBSCRIBE_PATH).query(true).delay(10000).reply(reply);
    utils
      .createNock()
      .persist()
      .get(LEAVE_PATH)
      .query(true)
      .reply(200, { status: 200, message: 'OK', service: 'Presence' }, JS_HEADERS);
  };

  // endregion

  // region Client helpers

  /**
   * Options not listed in the public configuration type which the client still reads: whether a status is
   * emitted for a successful and for a failed heartbeat (`ExtendedConfiguration` in
   * `src/core/interfaces/configuration.ts`).
   */
  type HiddenConfiguration = { announceSuccessfulHeartbeats?: boolean; announceFailedHeartbeats?: boolean };

  const createClient = (extra: Partial<ClientConfiguration> & HiddenConfiguration = {}, signed = true) => {
    pubnub = new PubNub({
      subscribeKey: SUBSCRIBE_KEY,
      publishKey: PUBLISH_KEY,
      userId: 'myUUID',
      ...(signed ? { secretKey: SECRET_KEY } : {}),
      ...extra,
    } as ClientConfiguration);

    return pubnub;
  };

  /** Customer policy: one retry after 10 ms for a failed first attempt. */
  const fastPolicy = (onShouldRetry?: (queryKeys: string[]) => void): RequestRetryPolicy => ({
    shouldRetry(request, _response, errorCategory, attempt) {
      if (onShouldRetry) onShouldRetry(Object.keys(request.queryParameters ?? {}));
      return errorCategory !== undefined && attempt === 1;
    },
    getDelay: () => 10,
    validate: () => {},
  });

  /** Settle a Promise call: resolved value, or the `status` of the error it was rejected with. */
  const settle = async <T>(call: Promise<T>): Promise<{ value?: T; status?: StatusLike; rejected: boolean }> => {
    try {
      return { value: await call, rejected: false };
    } catch (error) {
      return { status: (error as { status?: StatusLike }).status ?? {}, rejected: true };
    }
  };

  const rejection = (outcome: { status?: StatusLike; rejected: boolean }) =>
    outcome.rejected ? `${outcome.status?.category} ${outcome.status?.statusCode}` : 'none';

  /** Collect status events; resolves with everything received so far once `until` matches one. */
  const statusesUntil = (client: PubNub, until: (status: StatusLike) => boolean) =>
    new Promise<StatusLike[]>((resolve) => {
      const statuses: StatusLike[] = [];
      client.addListener({
        status: (status) => {
          statuses.push(status as StatusLike);
          if (until(status as StatusLike)) resolve(statuses);
        },
      });
    });

  const expectControl = () =>
    expect(attempts[0]?.verified, 'control: attempt 1 must carry the signature the service model computes').to.equal(
      true,
    );

  const verified = () => attempts.map((attempt) => attempt.verified);

  /** AC-13: every attempt carries the parameters (and body) of attempt 1; only `timestamp` and `signature` vary. */
  const expectSameParameters = (compareBody = false) => {
    const [first, ...rest] = attempts;
    const stable = (query: Record<string, string>) => {
      const copy = { ...query };
      delete copy.timestamp;
      delete copy.signature;
      return copy;
    };

    attempts.forEach((attempt, index) => {
      expect(attempt.signatures, `attempt ${index + 1} signature count`).to.have.lengthOf(1);
      expect(attempt.signatures[0].startsWith('v2.'), `attempt ${index + 1} signature prefix`).to.equal(true);
    });
    rest.forEach((attempt, index) => {
      expect(Object.keys(attempt.query).sort(), `attempt ${index + 2} query keys`).to.deep.equal(
        Object.keys(first.query).sort(),
      );
      expect(stable(attempt.query), `attempt ${index + 2} query values`).to.deep.equal(stable(first.query));
      if (compareBody) expect(attempt.body, `attempt ${index + 2} body`).to.equal(first.body);
    });
  };

  // endregion

  it('AC-1 AC-10 AC-13 signed hereNow resolves after one 503 with both attempts accepted and a fresh timestamp (Promise)', async function () {
    this.timeout(10000);
    mockGet(HERE_NOW_PATH, service([unavailable(), OK.hereNow()]));
    const client = createClient({ retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 2 }) });

    const outcome = await settle(client.hereNow({ channels: ['ch1'] }));

    expectControl();
    expect(rejection(outcome), 'rejection').to.equal('none');
    expect(outcome.value?.totalOccupancy).to.equal(0);
    expect(attempts).to.have.lengthOf(2);
    expect(verified()).to.deep.equal([true, true]);

    // AC-10: the retry is signed with its own timestamp.
    const [first, second] = attempts;
    expect(Number(second.query.timestamp)).to.be.greaterThan(Number(first.query.timestamp));
    expect(Math.abs(Number(second.query.timestamp) - second.receivedAtSecond)).to.be.at.most(1);

    // AC-13
    expectSameParameters();
  });

  it('AC-2 AC-13 signed fetchMessages resolves after two 503 in a row with all attempts accepted (Promise)', async function () {
    this.timeout(15000);
    mockGet(HISTORY_PATH, service([unavailable(), unavailable(), OK.fetchMessages()]));
    const client = createClient({ retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 3 }) });

    const outcome = await settle(client.fetchMessages({ channels: ['ch1'] }));

    expectControl();
    expect(rejection(outcome), 'rejection').to.equal('none');
    expect(outcome.value).to.deep.equal({ channels: {} });
    expect(attempts).to.have.lengthOf(3);
    expect(verified()).to.deep.equal([true, true, true]);

    // AC-13
    expectSameParameters();
  });

  it('AC-3 AC-13 signed grantToken succeeds after one 503 on the default policy with both POST attempts accepted (callback)', async function () {
    this.timeout(10000);
    mockPost(GRANT_PATH, service([unavailable(), OK.grantToken()]));
    const client = createClient();

    const calls: { error: boolean; token: unknown }[] = [];
    await new Promise<void>((resolve) => {
      client.grantToken({ ttl: 5, resources: { channels: { ch1: { read: true } } } }, (status, token) => {
        calls.push({ error: status.error, token });
        resolve();
      });
    });
    // Leave room for a second (unexpected) callback call.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expectControl();
    expect(calls).to.deep.equal([{ error: false, token: 'tok' }]);
    expect(attempts.map((attempt) => attempt.method)).to.deep.equal(['POST', 'POST']);
    expect(verified()).to.deep.equal([true, true]);

    // AC-13
    expectSameParameters(true);
  });

  it('AC-4 signed grantToken resolves when the first attempt ends in a connection reset (Promise)', async function () {
    this.timeout(10000);
    utils
      .createNock()
      .post(GRANT_PATH)
      .query(true)
      .replyWithError(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    mockPost(GRANT_PATH, service([OK.grantToken()]));
    const client = createClient({ retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 2 }) });

    const outcome = await settle(client.grantToken({ ttl: 5, resources: { channels: { ch1: { read: true } } } }));

    // The reset attempt is not recorded by nock: only the retry is.
    expect(rejection(outcome), 'rejection').to.equal('none');
    expect(outcome.value).to.equal('tok');
    expect(attempts).to.have.lengthOf(1);
    expect(verified()).to.deep.equal([true]);
  });

  it('AC-5 signed subscribe connects after one 503 on the handshake with no connection error status (event engine)', async function () {
    this.timeout(10000);
    mockSubscribe(service([unavailable(), OK.subscribe()]), 2);
    const client = createClient();
    const firstStatus = statusesUntil(client, () => true);

    client.subscribe({ channels: ['ch1'] });
    const statuses = await firstStatus;
    const handshakes = attempts.filter((attempt) => attempt.path === SUBSCRIBE_PATH && !('tt' in attempt.query));

    expectControl();
    expect(statuses[0].category).to.equal('PNConnectedCategory');
    expect(statuses.map((status) => status.category)).to.not.include('PNConnectionErrorCategory');
    expect(handshakes).to.have.lengthOf(2);
    expect(handshakes.map((attempt) => attempt.verified)).to.deep.equal([true, true]);
    expect(handshakes[1].receivedAt - handshakes[0].receivedAt).to.be.at.least(2000);
  });

  it('AC-6 signed subscribe connects after one 503 with no access denied status (legacy subscription manager)', async function () {
    this.timeout(10000);
    mockSubscribe(service([unavailable(), OK.subscribe()]), 2);
    const client = createClient({
      enableEventEngine: false,
      retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 1 }),
    });
    const settled = statusesUntil(
      client,
      (status) => status.category === 'PNConnectedCategory' || status.category === 'PNAccessDeniedCategory',
    );

    client.subscribe({ channels: ['ch1'] });
    const categories = (await settled).map((status) => status.category);

    expectControl();
    expect(categories).to.not.include('PNAccessDeniedCategory');
    expect(categories).to.include('PNConnectedCategory');
    expect(attempts.length).to.be.at.least(2);
    expect(attempts[1].verified, 'second subscribe request accepted').to.equal(true);
  });

  it('AC-7 signed heartbeat is acknowledged after one 503 with no failed heartbeat status (event engine)', async function () {
    this.timeout(10000);
    mockSubscribe(service([OK.subscribe()]), 1);
    mockGet(HEARTBEAT_PATH, service([unavailable(), OK.heartbeat()]));
    const client = createClient({
      heartbeatInterval: 60,
      announceSuccessfulHeartbeats: true,
      announceFailedHeartbeats: true,
    });
    const settled = statusesUntil(client, (status) => status.operation === 'PNHeartbeatOperation');

    client.subscribe({ channels: ['ch1'] });
    const heartbeatStatuses = (await settled).filter((status) => status.operation === 'PNHeartbeatOperation');
    const heartbeats = attempts.filter((attempt) => attempt.path === HEARTBEAT_PATH);

    expect(heartbeats[0]?.verified, 'control: heartbeat attempt 1 must carry the expected signature').to.equal(true);
    expect(
      heartbeatStatuses.filter((status) => status.error === true),
      'failed heartbeat statuses',
    ).to.have.lengthOf(0);
    expect(heartbeatStatuses[0].error).to.equal(false);
    expect(heartbeatStatuses[0].category).to.equal('PNAcknowledgmentCategory');
    expect(heartbeats).to.have.lengthOf(2);
    expect(heartbeats.map((attempt) => attempt.verified)).to.deep.equal([true, true]);
  });

  it('AC-8 signed hereNow reports 503, not 403, when every attempt is answered 503 (Promise)', async function () {
    this.timeout(10000);
    mockGet(HERE_NOW_PATH, service([unavailable()]));
    const client = createClient({ retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 1 }) });

    const outcome = await settle(client.hereNow({ channels: ['ch1'] }));

    expectControl();
    expect(outcome.rejected).to.equal(true);
    expect(outcome.status?.category).to.equal('PNServerErrorCategory');
    expect(outcome.status?.statusCode).to.equal(503);
    expect(attempts).to.have.lengthOf(2);
    expect(verified()).to.deep.equal([true, true]);
  });

  it('AC-9 signed hereNow answered 403 on the first attempt is rejected without a retry (Promise)', async function () {
    this.timeout(10000);
    mockGet(HERE_NOW_PATH, service([forbidden()]));
    const client = createClient({ retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 2 }) });

    const outcome = await settle(client.hereNow({ channels: ['ch1'] }));
    // A retry, if any, would come 2 to 3 s later.
    await new Promise((resolve) => setTimeout(resolve, 3500));

    expectControl();
    expect(outcome.rejected).to.equal(true);
    expect(outcome.status?.category).to.equal('PNAccessDeniedCategory');
    expect(outcome.status?.statusCode).to.equal(403);
    expect(attempts).to.have.lengthOf(1);
  });

  it('AC-11 retry of a signed hereNow equals the first attempt key for key when the clock is frozen (Promise)', async () => {
    clock = sinon.useFakeTimers({ toFake: ['Date'], now: 1700000000000 });
    mockGet(HERE_NOW_PATH, service([unavailable(), OK.hereNow()]));
    const client = createClient({ retryConfiguration: fastPolicy() });

    await settle(client.hereNow({ channels: ['ch1'] }));

    expectControl();
    expect(attempts).to.have.lengthOf(2);
    expect(attempts[0].query).to.include.keys('signature', 'timestamp', 'requestid');
    expect(attempts[1].query).to.deep.equal(attempts[0].query);
  });

  it('AC-12 retry of a signed hereNow sends and signs the token set between attempts (Promise)', async () => {
    mockGet(
      HERE_NOW_PATH,
      service([unavailable(), OK.hereNow()], {
        onRequest: (_attempt, index) => {
          if (index === 1) pubnub!.setToken('token-2');
        },
      }),
    );
    const client = createClient({ retryConfiguration: fastPolicy() });
    client.setToken('token-1');

    await settle(client.hereNow({ channels: ['ch1'] }));

    expectControl();
    expect(attempts).to.have.lengthOf(2);
    expect(attempts[0].query.auth).to.equal('token-1');
    expect(attempts[1].query.auth).to.equal('token-2');
    expect(attempts[1].signatures).to.have.lengthOf(1);
    expect(attempts[1].verified, 'attempt 2 accepted').to.equal(true);
  });

  it('AC-14 signed hereNow on the default policy is rejected with 503 after one request (Promise)', async function () {
    this.timeout(10000);
    mockGet(HERE_NOW_PATH, service([unavailable()]));
    const client = createClient();

    const outcome = await settle(client.hereNow({ channels: ['ch1'] }));
    // A retry, if any, would come 2 to 3 s later.
    await new Promise((resolve) => setTimeout(resolve, 3500));

    expectControl();
    expect(outcome.rejected).to.equal(true);
    expect(outcome.status?.category).to.equal('PNServerErrorCategory');
    expect(outcome.status?.statusCode).to.equal(503);
    expect(attempts).to.have.lengthOf(1);
  });

  it('AC-15 hereNow without a secretKey resolves after one 503 and sends no signature or timestamp (Promise)', async function () {
    this.timeout(10000);
    mockGet(HERE_NOW_PATH, service([unavailable(), OK.hereNow()], { signed: false }));
    const client = createClient({ retryConfiguration: PubNub.LinearRetryPolicy({ delay: 2, maximumRetry: 2 }) }, false);

    const outcome = await settle(client.hereNow({ channels: ['ch1'] }));

    expect(rejection(outcome), 'rejection').to.equal('none');
    expect(outcome.value?.totalOccupancy).to.equal(0);
    expect(attempts).to.have.lengthOf(2);
    attempts.forEach((attempt) => expect(attempt.query).to.not.have.any.keys('signature', 'timestamp'));
  });

  it('AC-17 customer retry policy is given the signed request and the retried hereNow resolves (Promise)', async () => {
    const shouldRetryQueryKeys: string[][] = [];
    mockGet(HERE_NOW_PATH, service([unavailable(), OK.hereNow()]));
    const client = createClient({ retryConfiguration: fastPolicy((keys) => shouldRetryQueryKeys.push(keys)) });

    const outcome = await settle(client.hereNow({ channels: ['ch1'] }));

    expectControl();
    expect(shouldRetryQueryKeys[0]).to.include.members(['uuid', 'pnsdk', 'timestamp', 'signature']);
    expect(rejection(outcome), 'rejection').to.equal('none');
    expect(outcome.value?.totalOccupancy).to.equal(0);
  });
});
