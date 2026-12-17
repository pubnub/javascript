"use strict";
/**
 * Pending presence announcements module.
 *
 * @internal
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PresenceAnnouncements = void 0;
const abort_signal_1 = require("./abort_signal");
/**
 * Tracker of presence announcements (`leave` and one-time `heartbeat`) which haven't completed yet.
 *
 * With retries, an announcement can still be waiting when an opposite one is made for the same channels. The newer
 * announcement wins:
 * - a heartbeat supersedes pending `leave` requests, so a stale `leave` can't mark the user offline while it is
 *   subscribed again;
 * - a `leave` supersedes pending one-time heartbeats, so a stale heartbeat can't mark the user online after it left.
 *
 * A superseded request which also targets other channels or groups is replaced by a request for only those.
 *
 * **Note:** A request attempt that already is on the wire can't be taken back: cancelling it only drops its outcome.
 *
 * @internal
 */
class PresenceAnnouncements {
    constructor() {
        /**
         * Announcements which haven't completed yet.
         */
        this.pending = new Set();
        /**
         * Whether `leave` requests can be retried.
         *
         * Turned off by {@link finalizeLeaves} (explicit client destroy) and turned back on when presence is announced again.
         */
        this.leaveRetries = true;
    }
    /**
     * Announce presence on channels and groups.
     *
     * Pending `leave` requests for them are stale now and are superseded.
     *
     * @param channels - List of channels on which presence is announced.
     * @param groups - List of channel groups on which presence is announced.
     * @param [send] - Function which sends a one-time heartbeat to track. Omitted when heartbeat is managed elsewhere
     * (for example, by the presence event engine).
     */
    announceHeartbeat(channels, groups, send) {
        this.leaveRetries = true;
        this.supersede('leave', channels, groups);
        if (send)
            this.track('heartbeat', channels, groups, true, send);
    }
    /**
     * Announce `leave` from channels and groups.
     *
     * Pending one-time heartbeats for them are stale now and are superseded.
     *
     * @param channels - List of channels which should be left.
     * @param groups - List of channel groups which should be left.
     * @param send - Function which sends `leave` request.
     */
    announceLeave(channels, groups, send) {
        this.supersede('heartbeat', channels, groups);
        this.track('leave', channels, groups, this.leaveRetries, send);
    }
    /**
     * Cancel all pending one-time heartbeats.
     *
     * Used when the subscription stops, so presence isn't announced after it.
     */
    cancelHeartbeats() {
        for (const announcement of [...this.pending]) {
            if (announcement.kind !== 'heartbeat')
                continue;
            this.pending.delete(announcement);
            announcement.abortSignal.abort();
        }
    }
    /**
     * Send pending and upcoming `leave` requests without retries.
     *
     * Used when the client is destroyed, so `leave` retries don't keep it (or the process) alive. Each pending `leave` is
     * cancelled and sent once more without retries. `leave` retries are turned back on when presence is announced again.
     */
    finalizeLeaves() {
        this.leaveRetries = false;
        for (const announcement of [...this.pending]) {
            if (announcement.kind !== 'leave' || !announcement.retry)
                continue;
            this.pending.delete(announcement);
            announcement.abortSignal.abort();
            this.track('leave', announcement.channels, announcement.groups, false, announcement.send);
        }
    }
    /**
     * Send an announcement and track it until it completes.
     *
     * @param kind - Kind of announcement.
     * @param channels - List of channels for announcement.
     * @param groups - List of channel groups for announcement.
     * @param retry - Whether the request can be retried.
     * @param send - Function which sends announcement request.
     */
    track(kind, channels, groups, retry, send) {
        if (channels.length === 0 && groups.length === 0)
            return;
        const announcement = { kind, channels, groups, retry, send, abortSignal: new abort_signal_1.AbortSignal() };
        this.pending.add(announcement);
        try {
            send({ channels, groups, retry, abortSignal: announcement.abortSignal }, () => this.pending.delete(announcement));
        }
        catch (_a) {
            this.pending.delete(announcement);
        }
    }
    /**
     * Cancel the part of pending announcements of `kind` which targets the provided channels and groups.
     *
     * An announcement which also targets other channels or groups is replaced by one for only those.
     *
     * @param kind - Kind of announcements which should be superseded.
     * @param channels - List of channels used by a newer announcement.
     * @param groups - List of channel groups used by a newer announcement.
     */
    supersede(kind, channels, groups) {
        if (this.pending.size === 0 || (channels.length === 0 && groups.length === 0))
            return;
        const channelsSet = new Set(channels);
        const groupsSet = new Set(groups);
        for (const announcement of [...this.pending]) {
            if (announcement.kind !== kind)
                continue;
            const remainingChannels = announcement.channels.filter((channel) => !channelsSet.has(channel));
            const remainingGroups = announcement.groups.filter((group) => !groupsSet.has(group));
            if (remainingChannels.length === announcement.channels.length &&
                remainingGroups.length === announcement.groups.length)
                continue;
            this.pending.delete(announcement);
            announcement.abortSignal.abort();
            this.track(kind, remainingChannels, remainingGroups, announcement.retry, announcement.send);
        }
    }
}
exports.PresenceAnnouncements = PresenceAnnouncements;
