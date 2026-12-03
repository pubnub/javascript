/**
 * Update Membership REST API module.
 *
 * Partial update via JSON Patch (RFC 6902).
 * Pass `operations` to send an ordered list exactly as written. The grouped fields keep a fixed order.
 * Accepts `add`/`replace`/`test` (JSON Pointer key-value pairs), `remove`
 * (JSON Pointer paths), and `move`/`copy` (JSON Pointer `{ from, path }` pairs)
 * and converts them to JSON Patch operations. Paths are sent verbatim.
 *
 * @internal
 */

import { TransportMethod } from '../../../types/transport-request';
import { TransportResponse } from '../../../types/transport-response';
import { AbstractRequest } from '../../../components/request';
import RequestOperation from '../../../constants/operations';
import * as DataSync from '../../../types/api/data-sync';
import { toJsonPatchOperations, validateJsonPatchInput } from '../../../types/api/data-sync';
import { KeySet } from '../../../types/api';
import { encodeString } from '../../../utils';

// --------------------------------------------------------
// ------------------------ Types -------------------------
// --------------------------------------------------------
// region Types

/**
 * Request configuration parameters.
 */
type RequestParameters = DataSync.UpdateMembershipParameters & {
  /**
   * PubNub REST API access key set.
   */
  keySet: KeySet;
};
// endregion

/**
 * Update Membership request.
 *
 * @internal
 */
export class UpdateMembershipRequest<Response extends DataSync.UpdateMembershipResponse> extends AbstractRequest<
  Response,
  Response
> {
  constructor(private readonly parameters: RequestParameters) {
    super({ method: TransportMethod.PATCH });
  }

  operation(): RequestOperation {
    return RequestOperation.PNUpdateDataSyncMembershipOperation;
  }

  async parse(response: TransportResponse): Promise<Response> {
    // The DataSync service returns the object envelope ({ data } or { data, meta }) without a
    // top-level HTTP status; surface `response.status` so callers can inspect it (parity with remove).
    const parsed = this.deserializeResponse(response);
    return { ...parsed, status: response.status } as Response;
  }

  validate(): string | undefined {
    if (!this.parameters.id) return 'Membership id cannot be empty';

    return validateJsonPatchInput(this.parameters);
  }

  protected get headers(): Record<string, string> | undefined {
    let headers = super.headers ?? {};

    if (this.parameters.ifMatchesEtag) headers = { ...headers, 'If-Match': this.parameters.ifMatchesEtag };

    return {
      ...headers,
      'Content-Type': 'application/json-patch+json',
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
    const { add, replace, remove, move, copy, test, operations } = this.parameters;

    const jsonPatchOps = toJsonPatchOperations({ add, replace, remove, move, copy, test, operations });
    return JSON.stringify(jsonPatchOps);
  }
}
