# Tempest Mainframe

Mainframe 0.2.2 offers two viewer paths under one Twitch listing.

| Twitch type | Viewer path |
| --- | --- |
| Video - Fullscreen | `video_overlay.html` |
| Video - Component | `video_component.html` |

Use `config.html` for the broadcaster configuration page. Enable the Twitch Extension Configuration Service for overlay tab position and initial view. Both player layouts read the same Mainframe catalog and enforce the same action permissions. Select a layout in the Twitch channel’s Extension Manager.

For the [Studio-linked local preview](TWITCH_STREAMING_EXTENSION.md), run Studio and use the preview server. For Twitch Hosted Test, upload the package to Mainframe’s Files tab. Use the existing Mainframe signing secret on the relay. The client supports the original Mainframe catalog and trigger routes, with the updated relay adding viewer-selected placement for sound alerts.

## Production boundary

The hosted EBS now:

1. Verifies the Twitch JWT signature, expiry, `channel_id`, role, and opaque viewer identity.
2. Resolves the signed channel to a broadcaster-paired PostgreSQL installation.
3. Applies per-viewer and per-channel request limits and makes repeated request identifiers idempotent.
4. Computes eligibility for the signed viewer, removes raw allow/block identity lists from the response, omits locked items configured as hidden, and rejects ineligible triggers before relay.
5. Restricts buttons to the viewer-safe catalog published by that channel's Studio and forwards accepted signals over its authenticated outbound connection. Studio repeats the access decision before dispatch.
6. Never exposes the local Tempest Bridge, relay credential, OAuth token, or local media to the Extension front end.

When a visible interaction is restricted to named viewers or assigned creators, an anonymous viewer sees **Share Twitch Identity** instead of an inert locked button. Selecting it opens Twitch's native identity-sharing consent. The hosted service recalculates eligibility from the newly signed identity before accepting any trigger; a denied or hidden interaction does not become available merely because identity was shared.

Studio also supports reusable streamer-named viewer groups. The streamer enters Twitch logins once, the connected Chatbot account resolves them to numeric Twitch IDs, and any interaction can select that group. Group names and login rosters remain local to Studio; the relay publishes only the resolved numeric eligibility list through the existing access-control schema, and viewer catalog responses still contain only the requesting viewer's eligibility.

The public Extension Client ID belongs in front-end/EBS configuration. The shared secret belongs only in the EBS secret store. See [TWITCH_EBS.md](TWITCH_EBS.md) for deployment and Studio connection instructions.

## Build hosted assets

Official builds embed `https://signal.tempestmainframe.com` automatically. The value is public and contains no credentials or path-specific token.

```powershell
pnpm run hosted:prepare
```

This command rebuilds and tests the EBS and Tempest Mainframe, verifies the Railway Docker boundary, forces the official service origin with mock mode disabled, and writes `apps/twitch-extension/release-assets/tempest-mainframe-0.2.2.zip`. The package verifier records the exact upload files, inventories, and SHA-256 digests. Generated ZIPs remain outside Git.

Set `TEMPEST_EXTENSION_EBS_URL` only to override the official endpoint for development or self-hosting; set `TEMPEST_EXTENSION_MOCK_MODE=1` for an explicit mock build. The generated `runtime-config.json` disables mock mode by default and is shared by every viewer. Add `https://signal.tempestmainframe.com` to Twitch's **Allowlist for URL Fetching Domains** before uploading the ZIP. Twitch supplies the hosted Extension CSP, so the packaged HTML does not define its own CSP meta tag.
