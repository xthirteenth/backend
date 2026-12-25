# AEXVA DEV protocol baseline — 2026-12-25

This is a reproducible **test configuration**, not a production deployment instruction.
No live subscription IDs, credentials, private keys, certificates, or DEV IP addresses
are stored here.

## Verified artifacts

| Component | Revision |
| --- | --- |
| Backend image | `799b95c3081f0edd16db65736a8d52218c830cf6` |
| Pinned frontend | `f3d093f5f23698d722ce745131dca2a9ee6ddfbb` |
| Node image | `cedc6f0ca855588a7fba78ad8caac893629cc777` |
| Mita / official test client | 3.41.0 |
| Xray | 26.11.9 |

## Isolated test deployment

- Only publish the necessary data-plane ports on the test node's public IP:
  TCP 18443 (Mieru), TCP 18444 (VLESS REALITY + Vision), TCP 18445
  (VLESS XHTTP + REALITY). Keep the management API, DB, cache and metrics private.
- Set `MIERU_ENABLED=true`, `MIERU_PORT=18443`, `MIERU_PROTOCOL=TCP`
  and preserve the node's remaining configuration. Set the corresponding
  node metadata `aexva.mieru` fields: enabled, public address, port and protocol.
- Use [dev-xray-profile.example.json](dev-xray-profile.example.json) as a template
  in an isolated panel. Replace the example hostname with an owned HTTPS endpoint,
  both distinct Reality private keys and short IDs, and the XHTTP path.
  Generate keys locally, never commit them. Validate the config with the
  installed Xray before applying it. The example is deliberately not deployable
  until placeholders are replaced.
- Bind both inbounds to the intended node and internal squad. Create two enabled
  hosts using the public address and corresponding ports; set SNI to the chosen
  HTTPS hostname and fingerprint to chrome. Ensure the public address is not
  localhost. Do not publish a plaintext VLESS listener.
- Keep the existing Mieru authorization sync and independent per-user credentials.
- Turn on **Allow individual protocol links / subscription page** only for an
  isolated test user with a valid expiry, sufficient traffic allowance and
  no effective HWID restriction. Import the generated HTTPS URL in a supported
  client or open it in a browser to copy a single protocol key.

## Verification performed

| Test | Result |
| --- | --- |
| Mieru official 3.41.0 client using the panel-issued mobile profile | HTTPS example.com and telegram.org returned 200; api.telegram.org returned 302 |
| Mieru official client using the generated native share link | HTTPS example.com and telegram.org returned 200 |
| Mieru UDP associate using 0.0.0.0:0 with DNS query to 1.1.1.1:53 | DNS response received with two answers |
| VLESS REALITY + Vision, Xray client constructed from the issued native URI | HTTPS example.com and telegram.org returned 200 |
| VLESS XHTTP + REALITY, Xray client constructed from the issued native URI | HTTPS example.com and telegram.org returned 200 |
| Native links enabled | HTTPS page plus 2 VLESS and 1 Mieru links |
| Native links disabled | AEXVA import URL and no native keys; mobile manifest remains available |
| Shadowrocket Mieru | User confirmed connection working after retesting |

Server-side probes were initiated from DEV against its public data-plane IP.
They validate authentication, protocol negotiation, DNS/HTTP egress and
subscription generation, not all external network paths or native mobile VPN
behavior. External VLESS connectivity and VLESS/NaiveProxy in the AEXVA mobile
client still require separate testing. The HTTPS Telegram website is not a
full Telegram messenger functional test.

## Next steps

1. Confirm VLESS REALITY and XHTTP from a separate network on a real device.
2. Add automated end-to-end protocol regression tests and disk monitoring.
3. Evaluate NaiveProxy via a separately managed sing-box service: authentication,
   per-user traffic, TLS lifecycle, subscription formats and mobile/cascade
   support. NaiveProxy is not implemented in this baseline.
4. Keep production and production databases untouched until individually approved.
