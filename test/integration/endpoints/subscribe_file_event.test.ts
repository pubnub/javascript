/* global describe, beforeEach, it, before, afterEach */

import assert from 'assert';
import nock from 'nock';

import PubNub from '../../../src/node/index';
import utils from '../../utils';

/**
 * File events whose download url can't be built from the publisher-supplied file part.
 *
 * Every scenario is the same: a receive response with `m1`, a file-kind envelope and `m2`, followed by a response
 * with `m3` for the request which carries the first response's cursor. `reconnect()` is never called.
 */
describe('subscribe file events with a malformed file part', () => {
  const ERR = 'Unable to create file download url.';
  const SUBSCRIBE_PATH = '/v2/subscribe/mySubKey/c1/0';
  const REPLY_HEADERS = { 'content-type': 'text/javascript' };

  const P1 = '{"id":"id-1","name":"a.txt"}';
  const P2 = '{"id":{"toString":1},"name":"a.txt"}';
  const P3 = '{"id":"id-1","name":{"toString":1}}';
  // Six ASCII characters `\ud800` inside the JSON string: `JSON.parse` in the SDK produces a lone high surrogate.
  const P4 = '{"id":"\\ud800","name":"a.txt"}';
  const P7 = '{"id":{},"name":"a.txt"}';
  const P8 = '{"id":123,"name":"a.txt"}';
  const P9 = '{"id":null,"name":"a.txt"}';
  const P10 = '{"name":"a.txt"}';
  const P11 = '"str"';

  const withPart = (part: string) => `{"message":"file msg","file":${part}}`;

  const eeConfiguration = {
    subscribeKey: 'mySubKey',
    publishKey: 'myPublishKey',
    origin: 'ps.pndsn.com',
    uuid: 'myUUID',
    useRequestId: false,
    autoNetworkDetection: false,
    enableEventEngine: true,
  };
  const legacyConfiguration = {
    subscribeKey: 'mySubKey',
    publishKey: 'myPublishKey',
    origin: 'ps.pndsn.com',
    uuid: 'myUUID',
    useRequestId: false,
    autoNetworkDetection: false,
    enableEventEngine: false,
  };

  const machines = [
    { label: 'EE', eventEngine: true },
    { label: 'legacy', eventEngine: false },
  ];

  type AnyEvent = Record<string, unknown>;
  type ScenarioResult = {
    /** Listener calls in order: `message:<payload>` or `file`. */
    calls: string[];
    fileEvents: AnyEvent[];
    messageEvents: AnyEvent[];
    /** Categories of every received status in order. */
    statuses: string[];
    /** Whether request with the first response's cursor (`tt=17000000000000040`, `tr=1`) has been sent. */
    nextCursorRequested: boolean;
    pubnub: PubNub;
  };

  let clients: PubNub[] = [];
  let previousFileSharingModule: string | undefined;

  const createClient = (eventEngine: boolean) => {
    const pubnub = new PubNub(eventEngine ? eeConfiguration : legacyConfiguration);
    clients.push(pubnub);
    return pubnub;
  };

  const batchBody = (payload: string) =>
    '{"t":{"t":"17000000000000040","r":1},"m":[' +
    '{"a":"3","f":514,"i":"pub-1","p":{"t":"17000000000000010","r":1},"k":"mySubKey","c":"c1","d":"m1"},' +
    `{"a":"3","f":514,"e":4,"i":"pub-1","p":{"t":"17000000000000020","r":1},"k":"mySubKey","c":"c1","d":${payload}},` +
    '{"a":"3","f":514,"i":"pub-1","p":{"t":"17000000000000030","r":1},"k":"mySubKey","c":"c1","d":"m2"}]}';

  const NEXT_BODY =
    '{"t":{"t":"17000000000000060","r":1},"m":[' +
    '{"a":"3","f":514,"i":"pub-1","p":{"t":"17000000000000050","r":1},"k":"mySubKey","c":"c1","d":"m3"}]}';

  /**
   * Mock the four subscribe requests and presence, subscribe to `c1` and wait for the first of: `m3` delivered, a
   * status other than `PNConnectedCategory`, 2000 ms.
   */
  const runScenario = (
    eventEngine: boolean,
    payload: string,
    beforeSubscribe?: () => void,
  ): Promise<ScenarioResult> => {
    const pubnub = createClient(eventEngine);
    const baseQuery: Record<string, string> = {
      heartbeat: '300',
      uuid: 'myUUID',
      pnsdk: `PubNub-JS-Nodejs/${pubnub.getVersion()}`,
    };
    if (eventEngine) baseQuery.ee = '';

    utils
      .createNock()
      .get(SUBSCRIBE_PATH)
      .query(baseQuery)
      .reply(200, '{"t":{"t":"17000000000000000","r":1},"m":[]}', REPLY_HEADERS);
    utils
      .createNock()
      .get(SUBSCRIBE_PATH)
      .query({ ...baseQuery, tt: '17000000000000000', tr: '1' })
      .reply(200, batchBody(payload), REPLY_HEADERS);
    const nextScope = utils
      .createNock()
      .get(SUBSCRIBE_PATH)
      .query({ ...baseQuery, tt: '17000000000000040', tr: '1' })
      .reply(200, NEXT_BODY, REPLY_HEADERS);
    utils
      .createNock()
      .persist()
      .get(SUBSCRIBE_PATH)
      .query({ ...baseQuery, tt: '17000000000000060', tr: '1' })
      .delay(500)
      .reply(200, '{"t":{"t":"17000000000000060","r":1},"m":[]}', REPLY_HEADERS);
    utils
      .createNock()
      .persist()
      .get('/v2/presence/sub-key/mySubKey/channel/c1/heartbeat')
      .query(true)
      .reply(200, '{"status":200,"message":"OK","service":"Presence"}', REPLY_HEADERS);
    utils
      .createNock()
      .persist()
      .get('/v2/presence/sub-key/mySubKey/channel/c1/leave')
      .query(true)
      .reply(200, '{"status":200,"message":"OK","service":"Presence"}', REPLY_HEADERS);

    return new Promise((resolve) => {
      const calls: string[] = [];
      const fileEvents: AnyEvent[] = [];
      const messageEvents: AnyEvent[] = [];
      const statuses: string[] = [];
      let settled = false;

      const settle = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          calls: [...calls],
          fileEvents: [...fileEvents],
          messageEvents: [...messageEvents],
          statuses: [...statuses],
          nextCursorRequested: nextScope.isDone(),
          pubnub,
        });
      };
      const timer = setTimeout(settle, 2000);

      pubnub.addListener({
        message(event) {
          if (settled) return;
          calls.push(`message:${String(event.message)}`);
          messageEvents.push(event as unknown as AnyEvent);
          if (event.message === 'm3') settle();
        },
        file(event) {
          if (settled) return;
          calls.push('file');
          fileEvents.push(event as unknown as AnyEvent);
        },
        status(status) {
          if (settled) return;
          statuses.push(String(status.category));
          if (status.category !== 'PNConnectedCategory') settle();
        },
      });

      if (beforeSubscribe) beforeSubscribe();
      pubnub.subscribe({ channels: ['c1'] });
    });
  };

  /** File event delivered for a file part which the download url can't be built from. */
  const assertFileEventWithError = (result: ScenarioResult) => {
    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    assert.strictEqual(event.channel, 'c1');
    assert.strictEqual(event.timetoken, '17000000000000020');
    assert.strictEqual(event.publisher, 'pub-1');
    assert.strictEqual(event.message, 'file msg');
    assert.strictEqual(event.error, ERR);
    assert.strictEqual('file' in event, false);
  };

  const pathnameOf = (url: unknown) => new URL(url as string).pathname;

  before(() => {
    nock.disableNetConnect();
  });

  beforeEach(() => {
    nock.cleanAll();
    clients = [];
    previousFileSharingModule = process.env.FILE_SHARING_MODULE;
  });

  afterEach(() => {
    if (previousFileSharingModule === undefined) delete process.env.FILE_SHARING_MODULE;
    else process.env.FILE_SHARING_MODULE = previousFileSharingModule;

    clients.forEach((client) => client.destroy(true));
    clients = [];
    nock.cleanAll();
  });

  machines.forEach(({ label, eventEngine }) => {
    it(`AC-1 (${label}) delivers the file event with error and no file part when file.id is an object`, async () => {
      const result = await runScenario(eventEngine, withPart(P2));

      assertFileEventWithError(result);
    });

    it(`AC-2 (${label}) delivers m1, the file event and m2 in order, each once, messages without error`, async () => {
      const result = await runScenario(eventEngine, withPart(P2));

      assert.deepStrictEqual(result.calls.slice(0, 3), ['message:m1', 'file', 'message:m2']);
      assert.strictEqual(result.calls.filter((call) => call === 'message:m1').length, 1);
      assert.strictEqual(result.calls.filter((call) => call === 'file').length, 1);
      assert.strictEqual(result.calls.filter((call) => call === 'message:m2').length, 1);
      assert.strictEqual('error' in result.messageEvents[0], false);
      assert.strictEqual('error' in result.messageEvents[1], false);
    });

    it(`AC-3 (${label}) emits only PNConnectedCategory by the time m3 is delivered`, async () => {
      const result = await runScenario(eventEngine, withPart(P2));

      assert.deepStrictEqual(result.statuses, ['PNConnectedCategory']);
      assert.strictEqual(result.calls.includes('message:m3'), true, `calls: ${JSON.stringify(result.calls)}`);
    });

    it(`AC-4 (${label}) moves the cursor past the bad file message and delivers m3 without reconnect()`, async () => {
      const result = await runScenario(eventEngine, withPart(P2));

      assert.strictEqual(result.calls.includes('message:m3'), true, `calls: ${JSON.stringify(result.calls)}`);
      assert.strictEqual(result.nextCursorRequested, true, 'request with tt=17000000000000040 and tr=1');
    });

    it(`AC-5 (${label}) delivers the file event with error when file.name is an object`, async () => {
      const result = await runScenario(eventEngine, withPart(P3));

      assertFileEventWithError(result);
      assert.deepStrictEqual(result.calls, ['message:m1', 'file', 'message:m2', 'message:m3']);
    });

    it(`AC-6 (${label}) reports the fixed error text when file.id has an unpaired surrogate`, async () => {
      const result = await runScenario(eventEngine, withPart(P4));

      assertFileEventWithError(result);
      assert.strictEqual(result.fileEvents[0].error, 'Unable to create file download url.');
      assert.deepStrictEqual(result.calls, ['message:m1', 'file', 'message:m2', 'message:m3']);
    });

    it(`AC-8 (${label}) keeps the file part with url and no error for a well-formed file message`, async () => {
      const result = await runScenario(eventEngine, withPart(P1));

      assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
      const event = result.fileEvents[0];
      const url = result.pubnub.getFileUrl({ channel: 'c1', id: 'id-1', name: 'a.txt' });
      assert.strictEqual(event.message, 'file msg');
      assert.strictEqual('error' in event, false);
      assert.deepStrictEqual(event.file, { id: 'id-1', name: 'a.txt', url });
      assert.strictEqual(pathnameOf(url), '/v1/files/mySubKey/channels/c1/files/id-1/a.txt');
    });
  });

  it('AC-7 (EE) delivers the file event with error when FILE_SHARING_MODULE is disabled', async () => {
    const result = await runScenario(true, withPart(P1), () => {
      process.env.FILE_SHARING_MODULE = 'disabled';
    });

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    assert.strictEqual(event.error, ERR);
    assert.strictEqual(event.message, 'file msg');
    assert.strictEqual('file' in event, false);
    assert.deepStrictEqual(result.calls, ['message:m1', 'file', 'message:m2', 'message:m3']);
    assert.deepStrictEqual(result.statuses, ['PNConnectedCategory']);
  });

  it('AC-9 (EE) keeps the file part when file.id is an empty object', async () => {
    const result = await runScenario(true, withPart(P7));

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    const file = event.file as AnyEvent;
    assert.strictEqual('error' in event, false);
    assert.deepStrictEqual(file.id, {});
    assert.strictEqual(file.name, 'a.txt');
    assert.strictEqual(pathnameOf(file.url), '/v1/files/mySubKey/channels/c1/files/%5Bobject%20Object%5D/a.txt');
  });

  it('AC-9 (EE) keeps the file part when file.id is a number', async () => {
    const result = await runScenario(true, withPart(P8));

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    const file = event.file as AnyEvent;
    assert.strictEqual('error' in event, false);
    assert.strictEqual(file.id, 123);
    assert.strictEqual(file.name, 'a.txt');
    assert.strictEqual(pathnameOf(file.url), '/v1/files/mySubKey/channels/c1/files/123/a.txt');
  });

  it('AC-9 (EE) keeps the file part when file.id is null', async () => {
    const result = await runScenario(true, withPart(P9));

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    const file = event.file as AnyEvent;
    assert.strictEqual('error' in event, false);
    assert.strictEqual(file.id, null);
    assert.strictEqual(file.name, 'a.txt');
    assert.strictEqual(pathnameOf(file.url), '/v1/files/mySubKey/channels/c1/files/null/a.txt');
  });

  it('AC-9 (EE) keeps the file part when file.id is missing', async () => {
    const result = await runScenario(true, withPart(P10));

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    const file = event.file as AnyEvent;
    assert.strictEqual('error' in event, false);
    assert.strictEqual(file.id, undefined);
    assert.strictEqual(file.name, 'a.txt');
    assert.strictEqual(pathnameOf(file.url), '/v1/files/mySubKey/channels/c1/files/undefined/a.txt');
  });

  it('AC-9 (EE) keeps the file part when the file part is a string', async () => {
    const result = await runScenario(true, withPart(P11));

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    const file = event.file as AnyEvent;
    assert.strictEqual('error' in event, false);
    assert.strictEqual(file.id, undefined);
    assert.strictEqual(file.name, undefined);
    assert.strictEqual(pathnameOf(file.url), '/v1/files/mySubKey/channels/c1/files/undefined/undefined');
  });

  it('AC-10 (EE) keeps "File information payload is missing." for a null payload', async () => {
    const result = await runScenario(true, 'null');

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    assert.strictEqual(event.error, 'File information payload is missing.');
    assert.strictEqual('file' in event, false);
    assert.strictEqual('message' in event, false);
    assert.strictEqual(result.calls.includes('message:m1'), true);
    assert.strictEqual(result.calls.includes('message:m2'), true);
  });

  it('AC-11 (EE) keeps "Unexpected file information payload data type." for a string payload', async () => {
    const result = await runScenario(true, '"plain text"');

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    assert.strictEqual(event.error, 'Unexpected file information payload data type.');
    assert.strictEqual('file' in event, false);
    assert.strictEqual('message' in event, false);
    assert.strictEqual(result.calls.includes('message:m1'), true);
    assert.strictEqual(result.calls.includes('message:m2'), true);
  });

  it('AC-12 (EE) delivers a file message without a file part with message only', async () => {
    const result = await runScenario(true, '{"message":"only text"}');

    assert.strictEqual(result.fileEvents.length, 1, `file listener calls (calls: ${JSON.stringify(result.calls)})`);
    const event = result.fileEvents[0];
    assert.strictEqual(event.message, 'only text');
    assert.strictEqual('file' in event, false);
    assert.strictEqual('error' in event, false);
  });

  it('AC-13 getFileUrl() still throws for an id which cannot be encoded and returns the url otherwise', () => {
    const pubnub = createClient(true);

    assert.throws(
      () => pubnub.getFileUrl({ channel: 'c1', id: { toString: 1 } as unknown as string, name: 'a.txt' }),
      TypeError,
    );
    assert.throws(() => pubnub.getFileUrl({ channel: 'c1', id: '\ud800', name: 'a.txt' }), URIError);
    assert.strictEqual(
      pathnameOf(pubnub.getFileUrl({ channel: 'c1', id: 'id-1', name: 'a.txt' })),
      '/v1/files/mySubKey/channels/c1/files/id-1/a.txt',
    );
  });
});
