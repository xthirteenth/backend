# AEXVA × Remnashop — DEV deployment preparation

**Not deployed.** Based on panel 3.4.11, tested DEV backend `4e3f3ab`.
Official Remnashop v1.3.1, cabinet v1.3.1, subscription-page v1.1.1
(stock Remnawave subpage backend 8.0.1). Uses published images and configuration,
not a copy of the subscription-page source or a reconstructed UI.

## Data flow

- Shop creates/renews panel users through the API. In opt-in commerce mode
  API-token requests and user webhooks return an ordinary HTTPS browser subscription URL.
  Admin-panel requests continue to return the individual user-selected subscription type.
- The separate stock subscription page serves status, expiry, traffic,
  renewal, account link and setup wizard. Its info API returns the same
  HTTPS URL, needed by the cabinet's renewal-link lookup.
- Configure an AEXVA guide for iOS/Android in the shop's Connect Guide.
  Add a **subscriptionLink** button with template `{{SUBSCRIPTION_LINK}}/connect`
  and text "Подключить AEXVA". It opens our small companion connection screen:
  an AEXVA import link and only the permitted native protocol keys.
  No native keys are shown when the user's opt-in is off. Actual native
  authorization is unchanged. The official page ignores the raw links array,
  so this second step is intentional, not claimed to be a native UI extension.
- The AEXVA app uses X-AEXVA-Client: 1. The Caddy route forwards
  JSON/profile requests directly to the panel, not to the stock page;
  non-app VPN subscription requests go via stock page to existing panel gate.
- No changes to node images, credentials, squads, traffic counters or
  quota logic. Flag defaults off for existing deployments.

## Standalone AEXVA page

Before installing the shop, the panel can serve a lightweight original AEXVA
subscription page directly. Set AEXVA_COMMERCE_PAGE_ENABLED=true on DEV with
the existing SUB_PUBLIC_DOMAIN; no new containers or domains are required.
Browser requests to the HTTPS subscription URL display account status, expiry
(Moscow time), usage, and an AEXVA import link. Native keys appear only if
the existing server-side opt-in and squad/host authorization allow them.
Expired, disabled and quota-exhausted subscriptions show status without
connection links. Raw non-browser requests retain their original permission
gate, and app JSON/profile requests continue using X-AEXVA-Client: 1.
When the shop is ready, the same renderer remains available under /connect.

The page needs no JavaScript, remote assets, cookies, or separate database.
Individual links can be selected and copied manually; direct open buttons depend
on the device's installed VPN client. No app download or payments are offered yet.

## Before deployment (manual approval)

1. Expand DEV disk to at least 40 GB or use a separate suitable server.
   Verify free space and RAM with headroom; do not prune named rollback images.
2. Arrange DNS A records for shop-dev, cabinet-dev and sub-dev.aexva.shop.
   They are proposed names only, not provisioned. The subpage must have its
   own domain because it serves /assets at root. Keep the old TEST domain
   reachable for old AEXVA links.
3. Build and verify the backend candidate in CI, then plan a DEV update.
   Save panel DB, original env/Caddy files and image tags. Keep rollback image.
4. Copy this directory to a private deployment location. Run
   `python3 init-secrets.py` exactly once; set REMNAWAVE_TOKEN (shop API)
   and REMNAWAVE_API_TOKEN (subscription page, read-only scopes for metadata,
   config list/read and subpage mapping). Use two separate DEV tokens.
   Keep the private APP_CRYPT_KEY backup; never commit .env files.
   Copy the generated REMNAWAVE_WEBHOOK_SECRET exactly to the panel's
   WEBHOOK_SECRET_HEADER; if the panel already uses a webhook secret,
   reuse it in the new shop instead. Preserve existing webhook recipients.
5. Validate with `docker compose config --quiet`; check images/disk before
   pulling. Deploy only after explicit approval and health checks.
6. Apply panel.env.fragment values deliberately to DEV, and append Caddy
   blocks (do not replace the existing site). Set the subpage domain and
   prefix consistently. Validate Caddy before applying. Start shop
   without payment credentials or live bot; only enable telegram Compose
   profile after a dedicated DEV bot is configured. Do not copy production DB.
7. In shop create a QA plan assigning explicit DEV squads (Naive, Mieru,
   VLESS), select a dedicated external squad/subpage config, set branding and
   Connect Guide button above. Inspect config after save; restart only the
   subscription page if necessary. Check old and new links.
8. Test trial/purchase with sandbox payment or admin-granted test
   balance only, renewal, cancellation, duplicate payment webhook,
   panel webhook synchronization and expiry. Test both metadata modes,
   each protocol, raw download denial when opt-in off, successful
   AEXVA JSON/profile with header, and valid renewal link. Confirm no
   cross-user link exposure. Train users on the 2-step connection flow.
   Do not accept real payments until device builds and billing pass.

## Rollback

Restore old panel env (flag false/absent, previous SUB_PUBLIC_DOMAIN,
webhook configuration), previous backend image and Caddy config. Do not
delete shop data volumes or users. Existing AEXVA links remain usable on
the old domain as long as that domain and old route remain unchanged.

## Current limitations

- Actual shop API, stock image boot, config schema compatibility, live
  purchase, Caddy public TLS and physical mobile client not verified yet.
- Subpage container is unmodified; per-protocol keys appear on the
  AEXVA companion screen, not inline in the official Remnashop UI.
- Telegram and payment settings intentionally omitted. Native opt-in is
  still independent of sales plans; changing squads does not automatically
  opt users into native-key export.
- Proposed DEV names and versions require review when deploying.
