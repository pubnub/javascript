/**
 * Set Membership REST API module.
 *
 * Create or replace (upsert) via PUT: creates the membership when no live record exists at the
 * path ID (HTTP 201), otherwise replaces it (HTTP 200). The class is always Global `Membership`.
 *
 * @internal
 */

import { TransportMethod } from '../../../types/transport-request';
import { TransportResponse } from '../../../types/transport-response';
import { AbstractRequest } from '../../../components/request';
import RequestOperation from '../../../constants/operations';
import * as DataSync from '../../../types/api/data-sync';
import { KeySet } from '../../../types/api';
import { encodeString } from '../../../utils';

// --------------------------------------------------------
// ------------------------ Types -------------------------
// --------------------------------------------------------
// region Types

/**
 * Request configuration parameters.
 */
type RequestParameters = DataSync.SetMembershipParameters & {
  /**
   * PubNub REST API access key set.
   */
  keySet: KeySet;
};
// endregion

/**
 * Set Membership request.
 *
 * @internal
 */
export class SetMembershipRequest<Response extends DataSync.SetMembershipResponse> extends AbstractRequest<
  Response,
  Response
> {
  constructor(private readonly parameters: RequestParameters) {
    super({ method: TransportMethod.PUT });
  }

  operation(): RequestOperation {
    return RequestOperation.PNSetDataSyncMembershipOperation;
  }

  async parse(response: TransportResponse): Promise<Response> {
    // The DataSync service returns the object envelope ({ data } or { data, meta }) without a
    // top-level HTTP status; surface `response.status` so callers can inspect it (parity with remove).
    const parsed = this.deserializeResponse(response);
    return { ...parsed, status: response.status } as Response;
  }

  validate(): string | undefined {
    // `userId` / `channelId` are optional: only creation needs them, and the service decides
    // whether the PUT creates or replaces.
    if (!this.parameters.id) return 'Membership id cannot be empty';
    if (!this.parameters.data) return 'Membership data cannot be empty';
    if (!this.parameters.data.classVersion) return 'Membership class version cannot be empty';
  }

  protected get headers(): Record<string, string> | undefined {
    let headers = super.headers ?? {};

    if (this.parameters.ifMatchesEtag) headers = { ...headers, 'If-Match': this.parameters.ifMatchesEtag };
    if (this.parameters.ifNoneMatch) headers = { ...headers, 'If-None-Match': this.parameters.ifNoneMatch };

    return {
      ...headers,
      'Content-Type': 'application/vnd.pubnub.objects.membership+json;version=1',
    };
  }

  protected get path(): string {
    const {
      keySet: { subscribeKey },
      id,
    } = this.parameters;

    return `/v1/datasync/subkeys/${subscribeKey}/memberships/${encodeString(id)}`;
  }

  protected get body(): ArrayBuffer | string | undefined {
    const { userId, channelId, data } = this.parameters;

    return JSON.stringify({
      data: {
        ...(userId !== undefined ? { userId } : {}),
        ...(channelId !== undefined ? { channelId } : {}),
        relationshipClassVersion: data.classVersion,
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.payload !== undefined ? { payload: data.payload } : {}),
      },
    });
  }
}
