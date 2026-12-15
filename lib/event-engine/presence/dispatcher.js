"use strict";
/**
 * Presence Event Engine effects dispatcher.
 *
 * @internal
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PresenceEventEngineDispatcher = void 0;
const abort_signal_1 = require("../../core/components/abort_signal");
const categories_1 = __importDefault(require("../../core/constants/categories"));
const core_1 = require("../core");
const operations_1 = __importDefault(require("../../core/constants/operations"));
const pubnub_error_1 = require("../../errors/pubnub-error");
const effects = __importStar(require("./effects"));
const events = __importStar(require("./events"));
/**
 * Presence Event Engine dispatcher.
 *
 * Dispatcher responsible for presence events handling and corresponding effects execution.
 *
 * @internal
 */
class PresenceEventEngineDispatcher extends core_1.Dispatcher {
    constructor(engine, presenceDependencies) {
        super(presenceDependencies, presenceDependencies.config.logger());
        this.presenceDependencies = presenceDependencies;
        /**
         * `leave` requests which haven't completed yet.
         *
         * With retries, a `leave` can still be waiting when the user subscribes to the same channels again. The newer
         * heartbeat supersedes it for those channels (see {@link supersedeLeaves}), so a stale `leave` can't mark the user
         * offline while it is subscribed.
         */
        this.pendingLeaves = new Set();
        this.on(effects.heartbeat.type, (0, core_1.asyncHandler)((payload_1, abortSignal_1, _a) => __awaiter(this, [payload_1, abortSignal_1, _a], void 0, function* (payload, abortSignal, { heartbeat, presenceState, config }) {
            abortSignal.throwIfAborted();
            // This heartbeat announces presence on its channels and groups: a `leave` for them is stale now.
            this.supersedeLeaves(payload.channels, payload.groups);
            try {
                const result = yield heartbeat(Object.assign(Object.assign({ abortSignal: abortSignal, channels: payload.channels, channelGroups: payload.groups }, (config.maintainPresenceState && { state: presenceState })), { heartbeat: config.presenceTimeout }));
                engine.transition(events.heartbeatSuccess(200));
            }
            catch (e) {
                if (e instanceof pubnub_error_1.PubNubError) {
                    if (e.status && e.status.category == categories_1.default.PNCancelledCategory)
                        return;
                    engine.transition(events.heartbeatFailure(e));
                }
            }
        })));
        this.on(effects.leave.type, (0, core_1.asyncHandler)((payload_1, _1, _a) => __awaiter(this, [payload_1, _1, _a], void 0, function* (payload, _, { config }) {
            if (!config.suppressLeaveEvents)
                this.sendLeave(payload.channels, payload.groups);
        })));
        this.on(effects.wait.type, (0, core_1.asyncHandler)((_1, abortSignal_1, _a) => __awaiter(this, [_1, abortSignal_1, _a], void 0, function* (_, abortSignal, { heartbeatDelay }) {
            const { cancelDelay, promise } = heartbeatDelay();
            abortSignal.throwIfAborted();
            const unsubscribeAbortListener = abortSignal.subscribe(() => cancelDelay());
            yield promise;
            unsubscribeAbortListener();
            abortSignal.throwIfAborted();
            return engine.transition(events.timesUp());
        })));
        this.on(effects.emitStatus.type, (0, core_1.asyncHandler)((payload_1, _1, _a) => __awaiter(this, [payload_1, _1, _a], void 0, function* (payload, _, { emitStatus, config }) {
            if (config.announceFailedHeartbeats && (payload === null || payload === void 0 ? void 0 : payload.error) === true) {
                emitStatus(Object.assign(Object.assign({}, payload), { operation: operations_1.default.PNHeartbeatOperation }));
            }
            else if (config.announceSuccessfulHeartbeats && payload.statusCode === 200) {
                emitStatus(Object.assign(Object.assign({}, payload), { error: false, operation: operations_1.default.PNHeartbeatOperation, category: categories_1.default.PNAcknowledgmentCategory }));
            }
        })));
    }
    /**
     * Send `leave` and track it until it completes.
     *
     * @param channels - List of channels which should be left.
     * @param groups - List of channel groups which should be left.
     */
    sendLeave(channels, groups) {
        if (channels.length === 0 && groups.length === 0)
            return;
        const pendingLeave = { channels, groups, abortSignal: new abort_signal_1.AbortSignal() };
        this.pendingLeaves.add(pendingLeave);
        try {
            this.presenceDependencies.leave({ channels, channelGroups: groups, abortSignal: pendingLeave.abortSignal }, () => this.pendingLeaves.delete(pendingLeave));
        }
        catch (_) {
            this.pendingLeaves.delete(pendingLeave);
        }
    }
    /**
     * Cancel the part of not completed `leave` requests which targets channels and groups that are used again.
     *
     * A `leave` which also targets other channels or groups is replaced by a `leave` for only those, so they still get
     * `leave` instead of `timeout`.
     *
     * **Note:** A `leave` attempt that already is on the wire can't be taken back: cancelling it only drops its outcome.
     *
     * @param channels - List of channels on which presence is announced.
     * @param groups - List of channel groups on which presence is announced.
     */
    supersedeLeaves(channels, groups) {
        if (this.pendingLeaves.size === 0 || (channels.length === 0 && groups.length === 0))
            return;
        for (const pendingLeave of [...this.pendingLeaves]) {
            const remainingChannels = pendingLeave.channels.filter((channel) => !channels.includes(channel));
            const remainingGroups = pendingLeave.groups.filter((group) => !groups.includes(group));
            if (remainingChannels.length === pendingLeave.channels.length &&
                remainingGroups.length === pendingLeave.groups.length)
                continue;
            this.presenceDependencies.config.logger().debug('PresenceEventEngine', () => ({
                messageType: 'object',
                message: {
                    channels: pendingLeave.channels,
                    groups: pendingLeave.groups,
                    remainingChannels,
                    remainingGroups,
                },
                details: 'Cancel superseded leave request:',
            }));
            this.pendingLeaves.delete(pendingLeave);
            pendingLeave.abortSignal.abort();
            this.sendLeave(remainingChannels, remainingGroups);
        }
    }
}
exports.PresenceEventEngineDispatcher = PresenceEventEngineDispatcher;
