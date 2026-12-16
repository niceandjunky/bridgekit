# Core employee API wire-contract research

## Conclusion

The name "Core" does not identify one vendor API strongly enough to verify a
wire contract. Research surfaced at least two unrelated public products with
relevant "Core" naming and their own APIs:

- CoreHR: https://corehr.ro/openapi.yaml
- BQE CORE: https://api-explorer.bqecore.com/

No repository file identifies which product is intended, and the API details
cannot safely be inferred from the name.

## Facts still required

To resume this ticket, provide the intended vendor and API version plus
official documentation or redacted examples for:

- base URL and environment-specific URL form;
- authentication scheme and token acquisition;
- employee list endpoint, HTTP method, and supported query options;
- request and response envelopes, including pagination;
- employee identity, status, active/inactive, and version fields;
- filtering and sorting syntax;
- rate-limit and retry headers, retryable error responses, and documented
  maximum retry delays.

Redacted sample employee-list requests and responses are sufficient where
official public documentation is unavailable.

## Planning consequence

The Core adapter's endpoint and response model remain intentionally unspecified
until the intended product is named. Reusable Bridgekit API mechanics and the
Client-owned Polling Driver seam can still be designed independently.
