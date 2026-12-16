"use strict";
/**
 * Announce leave REST API module.
 *
 * @internal
 */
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
exports.PresenceLeaveRequest = void 0;
const request_1 = require("../../components/request");
const operations_1 = __importDefault(require("../../constants/operations"));
const utils_1 = require("../../utils");
// endregion
/**
 * Announce user leave request.
 *
 * @internal
 */
class PresenceLeaveRequest extends request_1.AbstractRequest {
    constructor(parameters) {
        // Cancellable, so a `leave` that is waiting for a retry can be dropped when presence is announced again.
        super({ cancellable: true });
        this.parameters = parameters;
        if (this.parameters.channelGroups)
            this.parameters.channelGroups = Array.from(new Set(this.parameters.channelGroups));
        if (this.parameters.channels)
            this.parameters.channels = Array.from(new Set(this.parameters.channels));
    }
    operation() {
        return operations_1.default.PNUnsubscribeOperation;
    }
    request() {
        const request = super.request();
        // Sent once only (for example, when the client is destroyed).
        if (this.parameters.retry === false)
            request.retriable = false;
        return request;
    }
    validate() {
        const { keySet: { subscribeKey }, channels = [], channelGroups = [], } = this.parameters;
        if (!subscribeKey)
            return 'Missing Subscribe Key';
        if (channels.length === 0 && channelGroups.length === 0)
            return 'At least one `channel` or `channel group` should be provided.';
    }
    parse(response) {
        const _super = Object.create(null, {
            parse: { get: () => super.parse }
        });
        return __awaiter(this, void 0, void 0, function* () {
            return _super.parse.call(this, response).then((_) => ({}));
        });
    }
    get path() {
        var _a;
        const { keySet: { subscribeKey }, channels, } = this.parameters;
        return `/v2/presence/sub-key/${subscribeKey}/channel/${(0, utils_1.encodeNames)((_a = channels === null || channels === void 0 ? void 0 : channels.sort()) !== null && _a !== void 0 ? _a : [], ',')}/leave`;
    }
    get queryParameters() {
        const { channelGroups } = this.parameters;
        if (!channelGroups || channelGroups.length === 0)
            return {};
        return { 'channel-group': channelGroups.sort().join(',') };
    }
}
exports.PresenceLeaveRequest = PresenceLeaveRequest;
