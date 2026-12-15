/**
 * Presence Event Engine effects dispatcher.
 *
 * @internal
 */

import { PrivateClientConfiguration } from '../../core/interfaces/configuration';
import { Payload, ResultCallback, StatusCallback } from '../../core/types/api';
import { AbortSignal } from '../../core/components/abort_signal';
import StatusCategory from '../../core/constants/categories';
import { asyncHandler, Dispatcher, Engine } from '../core';
import PNOperations from '../../core/constants/operations';
import * as Presence from '../../core/types/api/presence';
import { PubNubError } from '../../errors/pubnub-error';
import * as effects from './effects';
import * as events from './events';

/**
 * Presence Event Engine dependencies set (configuration).
 *
 * @internal
 */
export type Dependencies = {
  heartbeat: (
    parameters: Presence.CancelablePresenceHeartbeatParameters,
    callback?: ResultCallback<Presence.PresenceHeartbeatResponse>,
  ) => Promise<Presence.PresenceHeartbeatResponse | void>;
  leave: (parameters: Presence.CancelablePresenceLeaveParameters, callback: StatusCallback) => void;
  heartbeatDelay: () => { cancelDelay: () => void; promise: Promise<void> };

  config: PrivateClientConfiguration;
  presenceState: Record<string, Payload>;

  /* eslint-disable  @typescript-eslint/no-explicit-any */
  emitStatus: (status: any) => void;
};

/**
 * `leave` request which has been sent and hasn't completed yet (in flight or waiting for a retry).
 *
 * @internal
 */
type PendingLeave = {
  channels: string[];
  groups: string[];
  abortSignal: AbortSignal;
};

/**
 * Presence Event Engine dispatcher.
 *
 * Dispatcher responsible for presence events handling and corresponding effects execution.
 *
 * @internal
 */
export class PresenceEventEngineDispatcher extends Dispatcher<effects.Effects, Dependencies> {
  /**
   * `leave` requests which haven't completed yet.
   *
   * With retries, a `leave` can still be waiting when the user subscribes to the same channels again. The newer
   * heartbeat supersedes it for those channels (see {@link supersedeLeaves}), so a stale `leave` can't mark the user
   * offline while it is subscribed.
   */
  private readonly pendingLeaves: Set<PendingLeave> = new Set();

  constructor(
    engine: Engine<events.Events, effects.Effects>,
    private readonly presenceDependencies: Dependencies,
  ) {
    super(presenceDependencies, presenceDependencies.config.logger());

    this.on(
      effects.heartbeat.type,
      asyncHandler(async (payload, abortSignal, { heartbeat, presenceState, config }) => {
        abortSignal.throwIfAborted();

        // This heartbeat announces presence on its channels and groups: a `leave` for them is stale now.
        this.supersedeLeaves(payload.channels, payload.groups);

        try {
          const result = await heartbeat({
            abortSignal: abortSignal,
            channels: payload.channels,
            channelGroups: payload.groups,
            ...(config.maintainPresenceState && { state: presenceState }),
            heartbeat: config.presenceTimeout!,
          });
          engine.transition(events.heartbeatSuccess(200));
        } catch (e) {
          if (e instanceof PubNubError) {
            if (e.status && e.status.category == StatusCategory.PNCancelledCategory) return;
            engine.transition(events.heartbeatFailure(e));
          }
        }
      }),
    );

    this.on(
      effects.leave.type,
      asyncHandler(async (payload, _, { config }) => {
        if (!config.suppressLeaveEvents) this.sendLeave(payload.channels, payload.groups);
      }),
    );

    this.on(
      effects.wait.type,
      asyncHandler(async (_, abortSignal, { heartbeatDelay }) => {
        const { cancelDelay, promise } = heartbeatDelay();
        abortSignal.throwIfAborted();
        const unsubscribeAbortListener = abortSignal.subscribe(() => cancelDelay());

        await promise;

        unsubscribeAbortListener();
        abortSignal.throwIfAborted();

        return engine.transition(events.timesUp());
      }),
    );

    this.on(
      effects.emitStatus.type,
      asyncHandler(async (payload, _, { emitStatus, config }) => {
        if (config.announceFailedHeartbeats && payload?.error === true) {
          emitStatus({ ...payload, operation: PNOperations.PNHeartbeatOperation });
        } else if (config.announceSuccessfulHeartbeats && payload.statusCode === 200) {
          emitStatus({
            ...payload,
            error: false,
            operation: PNOperations.PNHeartbeatOperation,
            category: StatusCategory.PNAcknowledgmentCategory,
          });
        }
      }),
    );
  }

  /**
   * Send `leave` and track it until it completes.
   *
   * @param channels - List of channels which should be left.
   * @param groups - List of channel groups which should be left.
   */
  private sendLeave(channels: string[], groups: string[]) {
    if (channels.length === 0 && groups.length === 0) return;

    const pendingLeave: PendingLeave = { channels, groups, abortSignal: new AbortSignal() };
    this.pendingLeaves.add(pendingLeave);

    try {
      this.presenceDependencies.leave({ channels, channelGroups: groups, abortSignal: pendingLeave.abortSignal }, () =>
        this.pendingLeaves.delete(pendingLeave),
      );
    } catch (_) {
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
  private supersedeLeaves(channels: string[], groups: string[]) {
    if (this.pendingLeaves.size === 0 || (channels.length === 0 && groups.length === 0)) return;

    for (const pendingLeave of [...this.pendingLeaves]) {
      const remainingChannels = pendingLeave.channels.filter((channel) => !channels.includes(channel));
      const remainingGroups = pendingLeave.groups.filter((group) => !groups.includes(group));
      if (
        remainingChannels.length === pendingLeave.channels.length &&
        remainingGroups.length === pendingLeave.groups.length
      )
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
