# AEXVA Mieru integration

The Mieru integration provides the AEXVA mobile manifest and engine profile, plus an optional upstream-compatible `mierus://` share link. The existing Mihomo generator also supports native `type: mieru` entries; its legacy client-specific public routes are not enabled.

A node is included only when its Node Metadata contains an enabled `aexva.mieru` object. The configured port and protocol must match `MIERU_PORT` and `MIERU_PROTOCOL` on that node. The optional `address` overrides the node's public `address` field.

Example Node Metadata payload:

```json
{
  "metadata": {
    "aexva": {
      "mieru": {
        "enabled": true,
        "address": "vpn.example.com",
        "port": 62000,
        "protocol": "TCP"
      }
    }
  }
}
```

Use the existing Node Metadata upsert API for the target node. Preserve any unrelated metadata keys when updating the JSON object.

The generated Mihomo proxy uses the numeric Remnawave user ID as the Mieru username and the user's VLESS UUID as the Mieru password. This matches the values the Node integration sends to Mita. `transport` is set to the configured `TCP` or `UDP` listener protocol and `udp` is enabled for UDP associate support.

Mieru proxies are appended only for nodes attached to hosts that survived normal subscription filtering. Disabled nodes, disabled Mieru metadata, invalid ports, and unsupported protocols are skipped. The legacy Mihomo generator includes Mieru only when the corresponding host is not excluded from the `MIHOMO` response type. Stash output intentionally omits Mieru. The AEXVA manifest and optional native links follow their own visibility and permission checks.

## AEXVA images

The integration branch CI builds the pinned AEXVA frontend and packages it in the backend image. On pushes that pass the Docker checks, CI publishes `ghcr.io/xthirteenth/backend:sha-<backend-commit>` and node CI publishes `ghcr.io/xthirteenth/node:sha-<node-commit>`. Set `AEXVA_BACKEND_IMAGE` and `AEXVA_NODE_IMAGE` to verified tags (or digests) in the respective Compose environment. No deployment is performed by CI. The backend entrypoint migrates and seeds its configured database: use an isolated database for the first launch.


## AEXVA-only subscription distribution

With native exports disabled, public links use `aexva://import/v1/<base64url(HTTPS subscription endpoint)>`. The original `SUB_PUBLIC_DOMAIN` remains the internal API location (including any path prefix). Base64url is encoding, not encryption; the entire link is a bearer credential. User and webhook responses keep the existing `subscriptionUrl` field, selecting AEXVA or HTTPS based on explicit native export permission. With permission off, browser/raw subscription requests are refused and the public info endpoint retains metadata without raw proxy links. Authenticated administrative diagnostics remain available. No database migration is needed. The X-AEXVA-Client header selects our API, not cryptographic client authentication.

## Optional individual protocol links

In the administrator panel open the user card and switch on **Allow individual protocol links**.
The setting is stored as the boolean `aexva.nativeLinksEnabled` in user metadata; missing or false
means AEXVA-only. No schema migration is required. With permission on, the normal user and subscription info
responses return an HTTPS subscription URL. Browsers receive the built-in subscription page;
non-browser requests receive the base64 list of native protocol URLs when available. The
AEXVA mobile response conditionally includes `native_links`; the app refreshes the
subscription before copying. Old client-specific subscription routes remain disabled.
The AEXVA import link and mobile API continue to work in both modes.

Export includes visible, enabled, assigned hosts and the existing VLESS, Trojan, Shadowsocks,
Hysteria2 generators plus the upstream-compatible Mieru simple share format `mierus://` (direct
and cascade). Protocol links respect the applicable host exclusions and user status, expiration,
traffic limit, and effective HWID settings. The public subscription info route uses the regular
subscription settings and external squad overrides; the mobile request additionally uses its
matched response rules. Raw exported keys cannot enforce HWID, so native export is suppressed
whenever effective HWID restrictions are enabled. Disabling export stops future issuance but
does not revoke already copied protocol credentials; rotate the underlying credentials if
revocation is necessary.

See [DEV protocol baseline](dev-protocol-smoke.md) for the verified Mieru, VLESS REALITY and VLESS XHTTP profile and test procedure.
