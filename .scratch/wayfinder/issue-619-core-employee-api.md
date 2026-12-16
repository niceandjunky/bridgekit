# Core employee API wire-contract research

## Conclusion

The intended vendor is **Core Software**, and the requested integration uses
the **v2 API**. Core documents the transport, List endpoint, pagination,
filtering, ordering, and response envelope needed to design a staff-member
snapshot adapter, but the available public material does not establish a
tenant-specific employee schema or prove that the List endpoint is an
authoritative point-in-time employee snapshot.

The API-specific design can therefore proceed with explicit provisional
assumptions for the tenant layout. It must not treat unverified fields, status
semantics, or page consistency as facts.

This file is investigation evidence for the wayfinding map. It is not a
canonical record of Current Bridgekit runtime behavior.

## Verified human input

The issue owner supplied these product and layout choices:

- use the v2 API;
- read staff through the List endpoint;
- use `staff_members` as the `contentType`;
- use the default layout;
- expect the fields `id`, `employee_id`, `first_name`, `last_name`, and `email`.

Source: [issue #619 owner comment](https://github.com/niceandjunky/bridgekit/issues/619#issuecomment-7785548789).
The expected field list and `staff_members` layout name are tenant-provided
facts; they are not independently established by the public documentation.

## Verified public API facts

### Connection and authentication

- Base URL form: `https://{company}.core-software.co.uk/api/v2`.
- Requests use `Authorization: Bearer {token}`.
- JSON requests use `Content-Type: application/json`.
- Tokens inherit the associated user's permissions.

Sources: [configure the API URL](https://apiv2docs.core-software.co.uk/#1-configure-your-api-url)
and [authentication](https://apiv2docs.core-software.co.uk/authentication/).

### Staff list request

The documented List endpoint is:

```http
POST /{contentType}
```

With the owner-provided content type, the candidate request becomes:

```http
POST https://{company}.core-software.co.uk/api/v2/staff_members
Authorization: Bearer {token}
Content-Type: application/json
```

`page` and `pageSize` are required integer request properties:

- pages start at `1`;
- `pageSize` has a maximum of `100`.

Optional request properties are:

- `filters`: an array of objects containing `field`, `filter`, and `value`;
- `ordering`: an object containing `field` and `order`, where `order` is
  `asc` or `desc`;
- `showDeleted`: a Boolean that defaults to `false`.

Multiple filters are combined with AND semantics. Supported filter operators
are the uppercase wire values `CONTAINS`, `STARTS_WITH`, `ENDS_WITH`, `EQUALS`,
`IN`, `BETWEEN`, `NOT_EQUALS`, `LESS_THAN`, `LESS_THAN_OR_EQUAL_TO`,
`GREATER_THAN`, `GREATER_THAN_OR_EQUAL_TO`, `DATE_IS`, `DATE_IS_NOT`,
`DATE_BEFORE`, and `DATE_AFTER`, subject to the documented value shapes.

Sources: [List endpoints](https://apiv2docs.core-software.co.uk/list/#endpoints),
[request parameters](https://apiv2docs.core-software.co.uk/list/#request-parameters),
[filter operators](https://apiv2docs.core-software.co.uk/list/#supported-filter-operators),
and [ordering](https://apiv2docs.core-software.co.uk/list/#ordering).

### Response and pagination

A successful response is documented as HTTP `200` with JSON containing:

- `data`: the returned objects;
- `pagination.page`: the current page;
- `pagination.pageSize`: the page size;
- `pagination.total`: the total matching object count;
- `pagination.totalPages`: the total page count.

Standard fields on returned objects include:

- integer `id`;
- creation and update timestamps;
- nullable `deleted_at`;
- nested author and group identifiers.

Other fields depend on the content type and configured layout.

Sources: [response fields](https://apiv2docs.core-software.co.uk/list/#response-fields)
and [standard fields](https://apiv2docs.core-software.co.uk/list/#standard-fields).

The adapter must request every page before publishing a Poll Run. This agrees
with Bridgekit's rule that polling is unfiltered and a Poll Run represents one
complete source snapshot, with pagination as a driver detail rather than a
partial-snapshot boundary. See
[Poll Run and Sync Log](../../docs/technical/polling-and-sync.md#poll-run-and-sync-log).

### Errors and retry signals

Core's error guide describes:

- `429 RATE_LIMITED`;
- `Retry-After` measured in seconds;
- `500`;
- `503`.

The documented error response has a uniform shape:

```json
{
  "success": false,
  "error": {
    "code": "RATE_LIMITED",
    "message": "<human-readable message>"
  }
}
```

`success` is always `false`, `error.code` and `error.message` are strings, and
`error.details` is an optional array of objects containing string `field` and
`message` properties. Client logic should use `error.code`, not the
human-readable `error.message`.

The guide explicitly qualifies its status and error codes as suggested values
that should be confirmed against the implementation. It does not provide quota
limits, a complete set of rate-limit headers, retry limits, or guaranteed
maximum backoff. The qualification does not explicitly cover the
`Retry-After` header, but its actual presence still requires tenant validation.

Sources: [error response fields](https://apiv2docs.core-software.co.uk/error-handling/#error-response-fields),
[rate limiting](https://apiv2docs.core-software.co.uk/error-handling/#rate-limited),
and [error-handling notes](https://apiv2docs.core-software.co.uk/error-handling/#notes).

## Candidate request

Subject to tenant validation, a deterministic full-list traversal can begin
with:

```http
POST https://{company}.core-software.co.uk/api/v2/staff_members
Authorization: Bearer {token}
Content-Type: application/json

{
  "page": 1,
  "pageSize": 100,
  "filters": [],
  "ordering": {
    "field": "id",
    "order": "asc"
  }
}
```

Subsequent requests should preserve the content type and request properties
while advancing `page` through the returned `totalPages`.

Explicit ordering is a safer adapter policy than relying on an undocumented
default order. It does not prove page consistency while Core records change.

## Facts still requiring tenant documentation or samples

Before implementing an authoritative adapter, provide or confirm:

1. A redacted `staff_members` default-layout List response proving that
   `id`, `employee_id`, `first_name`, `last_name`, and `email` are present and
   documenting their types and nullability.
2. Which field is the stable source identity:
   `id`, `employee_id`, or another tenant-defined field; also confirm
   uniqueness and whether either value can change.
3. How active and inactive staff are represented. `showDeleted` and
   `deleted_at` establish soft-delete behavior, not employment status.
4. Whether inactive or soft-deleted staff are part of the required full
   snapshot, and the exact filter needed to select that population.
5. Whether the authenticated token sees every required group and record.
6. The exact successful empty-result response and how permission-limited
   responses differ from an authoritative empty list.
7. Whether page contents remain consistent under concurrent create, update,
   delete, or status changes, and whether a snapshot or version cursor is
   available.
8. Actual tenant error responses and headers for rate limits and transient
   failures, especially any retry signals beyond `Retry-After`.

The List documentation is internally ambiguous in two places: its narrative
describes the default list layout while the parameter table refers to the
default edit layout, and its path examples include unexplained identifiers.
The actual tenant route should therefore be validated with a redacted request
and response. See [path parameters](https://apiv2docs.core-software.co.uk/list/#path-parameters).

## Planning consequence

The reusable Bridgekit HTTP and Polling Driver mechanics can now be designed.
The Core adapter can define a provisional `staff_members` request and parse the
documented pagination envelope, but its final field validation, identity
projection, active/inactive policy, and retry behavior must remain blocked
until the tenant-specific gaps above are resolved.
