# AEXVA Mieru integration

Mieru is emitted as a native `type: mieru` proxy in the Mihomo subscription (`MIHOMO` response type). It is deliberately not appended to Xray Base64, Clash, Stash, or sing-box output: those formats/clients do not consistently support Mieru. Mihomo supports the native Mieru proxy fields.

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

Mieru proxies are appended only for nodes attached to hosts that survived normal subscription filtering. Disabled nodes, disabled Mieru metadata, invalid ports, and unsupported protocols are skipped. The Mieru proxy is included only in Mihomo output, and only when the corresponding host is not excluded from the `MIHOMO` response type. Stash output intentionally omits Mieru.
