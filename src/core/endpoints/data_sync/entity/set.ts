/**
 * Set Entity REST API module.
 *
 * Create or replace (upsert) via PUT: creates the entity when no live record exists at the path ID
 * (HTTP 201), otherwise replaces it (HTTP 200). Creation requires `entityClass`; on replacement a
 * supplied class / level is an immutable identity assertion.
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
type RequestParameters = DataSync.SetEntityParameters & {
  /**
   * PubNub REST API access key set.
   */
  keySet: KeySet;
};
// endregion

/**
 * Set Entity request.
 *
 * @internal
 */
export class SetEntityRequest<Response extends DataSync.SetEntityResponse> extends AbstractRequest<Response, Response> {
  constructor(private readonly parameters: RequestParameters) {
    super({ method: TransportMethod.PUT });
  }

  operation(): RequestOperation {
    return RequestOperation.PNSetDataSyncEntityOperation;
  }

  async parse(response: TransportResponse): Promise<Response> {
    // The DataSync service returns the object envelope ({ data } or { data, meta }) without a
    // top-level HTTP status; surface `response.status` so callers can inspect it (parity with remove).
    const parsed = this.deserializeResponse(response);
    return { ...parsed, status: response.status } as Response;
  }

  validate(): string | undefined {
    if (!this.parameters.id) return 'Entity id cannot be empty';
    if (!this.parameters.data) return 'Entity data cannot be empty';
    if (this.parameters.data.classVersion === undefined || this.parameters.data.classVersion === null)
      return 'Entity class version cannot be empty';
  }

  protected get headers(): Record<string, string> | undefined {
    let headers = super.headers ?? {};

    if (this.parameters.ifMatchesEtag) headers = { ...headers, 'If-Match': this.parameters.ifMatchesEtag };
    if (this.parameters.ifNoneMatch) headers = { ...headers, 'If-None-Match': this.parameters.ifNoneMatch };

    return {
      ...headers,
      'Content-Type': 'application/vnd.pubnub.objects.entity+json;version=1',
    };
  }

  protected get path(): string {
    const {
      keySet: { subscribeKey },
      id,
    } = this.parameters;

    return `/v1/datasync/subkeys/${subscribeKey}/entities/${encodeString(id)}`;
  }

  protected get body(): ArrayBuffer | string | undefined {
    const { class: entityClass, classLevel, ttl, data } = this.parameters;

    return JSON.stringify({
      data: {
        ...(entityClass !== undefined ? { entityClass } : {}),
        entityClassVersion: data.classVersion,
        ...(classLevel !== undefined ? { entityClassLevel: classLevel } : {}),
        ...(ttl !== undefined ? { entityTtlSec: ttl } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.payload !== undefined ? { payload: data.payload } : {}),
      },
    });
  }
}
