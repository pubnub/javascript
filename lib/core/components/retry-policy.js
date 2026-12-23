"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.RetryPolicy = exports.Endpoint = void 0;
const categories_1 = __importDefault(require("../constants/categories"));
/**
 * HTTP status codes which represent definitive client-side outcomes and shouldn't be retried.
 *
 * `412` is a failed `If-Match` / `If-None-Match` precondition: resending the same conditional
 * request can never succeed.
 *
 * @internal
 */
const NON_RETRIABLE_STATUS_CODES = [404, 409, 412];
/**
 * Presence heartbeat request path.
 *
 * Matched strictly so `here now` for a channel named `heartbeat` or `get presence state` for a `heartbeat` user ID stay
 * in {@link Endpoint.Presence}. The channel segment can be empty or `,` when only channel groups are used.
 *
 * @internal
 */
const HEARTBEAT_PATH = /^\/v2\/presence\/sub-key\/[^/]+\/channel\/[^/]*\/heartbeat$/;
/**
 * Presence leave request path.
 *
 * Matched strictly for the same reason as {@link HEARTBEAT_PATH}.
 *
 * @internal
 */
const LEAVE_PATH = /^\/v2\/presence\/sub-key\/[^/]+\/channel\/[^/]*\/leave$/;
// --------------------------------------------------------
// ------------------------ Types -------------------------
// --------------------------------------------------------
// region Types
/**
 * List of known endpoint groups (by context).
 */
var Endpoint;
(function (Endpoint) {
    /**
     * Unknown endpoint.
     *
     * @internal
     */
    Endpoint["Unknown"] = "UnknownEndpoint";
    /**
     * The endpoints to send messages.
     *
     * This is related to the following functionality:
     * - `publish`
     * - `signal`
     * - `publish file`
     * - `fire`
     */
    Endpoint["MessageSend"] = "MessageSendEndpoint";
    /**
     * The endpoint for real-time update retrieval.
     *
     * This is related to the following functionality:
     * - `subscribe`
     */
    Endpoint["Subscribe"] = "SubscribeEndpoint";
    /**
     * The endpoint to access and manage `user_id` presence and fetch channel presence information.
     *
     * This is related to the following functionality:
     * - `get presence state`
     * - `set presence state`
     * - `here now`
     * - `where now`
     *
     * **Note:** `heartbeat` and `leave` aren't part of this group. Use {@link Endpoint.PresenceHeartbeat} and
     * {@link Endpoint.PresenceLeave} to control their retry. Since `15.0.0`, an `excluded` list with only this value
     * no longer keeps `heartbeat` and `leave` from being retried: add those two values to it as well.
     */
    Endpoint["Presence"] = "PresenceEndpoint";
    /**
     * The endpoint to announce `user_id` presence on channels and channel groups.
     *
     * This is related to the following functionality:
     * - `heartbeat`
     *
     * **Note:** The default retry policy (used with the event engine) retries a failed `heartbeat`. No scheduled
     * heartbeat is sent while a retry is waiting.
     */
    Endpoint["PresenceHeartbeat"] = "PresenceHeartbeatEndpoint";
    /**
     * The endpoint to announce that `user_id` left channels and channel groups.
     *
     * This is related to the following functionality:
     * - `leave` (sent on `unsubscribe`)
     *
     * **Note:** With the event engine, a `leave` that is waiting for a retry is cancelled for channels and groups on
     * which presence is announced again (subscribed again) before it is sent.
     *
     * **Note:** The default retry policy (used with the event engine) retries a failed `leave`. A retry that is waiting
     * keeps a Node.js process alive (about two minutes with the default policy when PubNub can't be reached). Call
     * `destroy()` when the client is no longer needed: it sends `leave` once, without retries.
     */
    Endpoint["PresenceLeave"] = "PresenceLeaveEndpoint";
    /**
     * The endpoint to access and manage files in channel-specific storage.
     *
     * This is related to the following functionality:
     * - `send file`
     * - `download file`
     * - `list files`
     * - `delete file`
     */
    Endpoint["Files"] = "FilesEndpoint";
    /**
     * The endpoint to access and manage messages for a specific channel(s) in the persistent storage.
     *
     * This is related to the following functionality:
     * - `fetch messages / message actions`
     * - `delete messages`
     * - `messages count`
     */
    Endpoint["MessageStorage"] = "MessageStorageEndpoint";
    /**
     * The endpoint to access and manage channel groups.
     *
     * This is related to the following functionality:
     * - `add channels to group`
     * - `list channels in group`
     * - `remove channels from group`
     * - `list channel groups`
     */
    Endpoint["ChannelGroups"] = "ChannelGroupsEndpoint";
    /**
     * The endpoint to access and manage device registration for channel push notifications.
     *
     * This is related to the following functionality:
     * - `enable channels for push notifications`
     * - `list push notification enabled channels`
     * - `disable push notifications for channels`
     * - `disable push notifications for all channels`
     */
    Endpoint["DevicePushNotifications"] = "DevicePushNotificationsEndpoint";
    /**
     * The endpoint to access and manage App Context objects.
     *
     * This is related to the following functionality:
     * - `set UUID metadata`
     * - `get UUID metadata`
     * - `remove UUID metadata`
     * - `get all UUID metadata`
     * - `set Channel metadata`
     * - `get Channel metadata`
     * - `remove Channel metadata`
     * - `get all Channel metadata`
     * - `manage members`
     * - `list members`
     * - `manage memberships`
     * - `list memberships`
     */
    Endpoint["AppContext"] = "AppContextEndpoint";
    /**
     * The endpoint to access and manage reactions for a specific message.
     *
     * This is related to the following functionality:
     * - `add message action`
     * - `get message actions`
     * - `remove message action`
     */
    Endpoint["MessageReactions"] = "MessageReactionsEndpoint";
})(Endpoint || (exports.Endpoint = Endpoint = {}));
// endregion
/**
 * Failed request retry policy.
 */
class RetryPolicy {
    static None() {
        return {
            shouldRetry(_request, _response, _errorCategory, _attempt, _statusCode) {
                return false;
            },
            getDelay(_attempt, _response) {
                return -1;
            },
            validate() {
                return true;
            },
        };
    }
    static LinearRetryPolicy(configuration) {
        var _a;
        return {
            delay: configuration.delay,
            maximumRetry: configuration.maximumRetry,
            excluded: (_a = configuration.excluded) !== null && _a !== void 0 ? _a : [],
            shouldRetry(request, response, error, attempt, statusCode) {
                return isRetriableRequest(request, response, error, attempt !== null && attempt !== void 0 ? attempt : 0, this.maximumRetry, this.excluded, statusCode);
            },
            getDelay(_, response) {
                let delay = -1;
                if (response && response.headers['retry-after'] !== undefined)
                    delay = parseInt(response.headers['retry-after'], 10);
                if (delay === -1)
                    delay = this.delay;
                return (delay + Math.random()) * 1000;
            },
            validate() {
                if (this.delay < 2)
                    throw new Error('Delay can not be set less than 2 seconds for retry');
            },
        };
    }
    static ExponentialRetryPolicy(configuration) {
        var _a;
        return {
            minimumDelay: configuration.minimumDelay,
            maximumDelay: configuration.maximumDelay,
            maximumRetry: configuration.maximumRetry,
            excluded: (_a = configuration.excluded) !== null && _a !== void 0 ? _a : [],
            shouldRetry(request, response, error, attempt, statusCode) {
                return isRetriableRequest(request, response, error, attempt !== null && attempt !== void 0 ? attempt : 0, this.maximumRetry, this.excluded, statusCode);
            },
            getDelay(attempt, response) {
                let delay = -1;
                if (response && response.headers['retry-after'] !== undefined)
                    delay = parseInt(response.headers['retry-after'], 10);
                if (delay === -1)
                    delay = Math.min(this.minimumDelay * Math.pow(2, attempt), this.maximumDelay);
                return (delay + Math.random()) * 1000;
            },
            validate() {
                if (this.minimumDelay < 2)
                    throw new Error('Minimum delay can not be set less than 2 seconds for retry');
            },
        };
    }
}
exports.RetryPolicy = RetryPolicy;
/**
 * Check whether request can be retried or not.
 *
 * @param req - Request for which retry ability is checked.
 * @param res - Service response which should be taken into consideration.
 * @param errorCategory - Request processing error category.
 * @param retryAttempt - Current retry attempt.
 * @param maximumRetry - Maximum retry attempts count according to the retry policy.
 * @param excluded - List of endpoints for which retry policy won't be applied.
 * @param statusCode - Response HTTP status code (available when request failed with an error and hence there is no
 * `res`).
 *
 * @return `true` if request can be retried.
 *
 * @internal
 */
const isRetriableRequest = (req, res, errorCategory, retryAttempt, maximumRetry, excluded, statusCode) => {
    var _a;
    if (errorCategory) {
        if (errorCategory === categories_1.default.PNCancelledCategory ||
            errorCategory === categories_1.default.PNBadRequestCategory ||
            errorCategory === categories_1.default.PNAccessDeniedCategory)
            return false;
    }
    if (isExcludedRequest(req, excluded))
        return false;
    else if (retryAttempt > maximumRetry)
        return false;
    // Status code is reported separately from the `res` when the request failed with an error.
    const status = (_a = res === null || res === void 0 ? void 0 : res.status) !== null && _a !== void 0 ? _a : statusCode;
    if (status !== undefined && NON_RETRIABLE_STATUS_CODES.includes(status))
        return false;
    return res ? res.status === 429 || res.status >= 500 : true;
};
/**
 * Check whether the provided request is in the list of endpoints for which retry is not allowed or not.
 *
 * @param req - Request which will be tested.
 * @param excluded - List of excluded endpoints configured for retry policy.
 *
 * @returns `true` if request has been excluded and shouldn't be retried.
 *
 * @internal
 */
const isExcludedRequest = (req, excluded) => excluded && excluded.length > 0 ? excluded.includes(endpointFromRequest(req)) : false;
/**
 * Identify API group from transport request.
 *
 * @param req - Request for which `path` will be analyzed to identify REST API group.
 *
 * @returns Endpoint group to which request belongs.
 *
 * @internal
 */
const endpointFromRequest = (req) => {
    let endpoint = Endpoint.Unknown;
    if (req.path.startsWith('/v2/subscribe'))
        endpoint = Endpoint.Subscribe;
    else if (req.path.startsWith('/publish/') || req.path.startsWith('/signal/'))
        endpoint = Endpoint.MessageSend;
    else if (HEARTBEAT_PATH.test(req.path))
        endpoint = Endpoint.PresenceHeartbeat;
    else if (LEAVE_PATH.test(req.path))
        endpoint = Endpoint.PresenceLeave;
    else if (req.path.startsWith('/v2/presence'))
        endpoint = Endpoint.Presence;
    else if (req.path.startsWith('/v2/history') || req.path.startsWith('/v3/history'))
        endpoint = Endpoint.MessageStorage;
    else if (req.path.startsWith('/v1/message-actions/'))
        endpoint = Endpoint.MessageReactions;
    else if (req.path.startsWith('/v1/channel-registration/'))
        endpoint = Endpoint.ChannelGroups;
    else if (req.path.startsWith('/v2/objects/'))
        endpoint = Endpoint.AppContext;
    else if (req.path.startsWith('/v1/push/') || req.path.startsWith('/v2/push/'))
        endpoint = Endpoint.DevicePushNotifications;
    else if (req.path.startsWith('/v1/files/'))
        endpoint = Endpoint.Files;
    return endpoint;
};
