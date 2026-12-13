# Mainframe local video preview

The overlay and component share a player client and one Twitch upload. See [Mainframe setup](TWITCH_EXTENSION.md).

For a Studio-linked preview on Windows, open Studio, then run from the workspace:

```powershell
pnpm extension:streaming:build
$env:TEMPEST_EXTENSION_HTTP_PREVIEW = '1'
$env:TEMPEST_STREAMING_EXTENSION_PORT = '8084'
pnpm extension:streaming:start --studio-preview
```

Open `http://127.0.0.1:8084/video_overlay.html` or `http://127.0.0.1:8084/video_component.html`. The previews read enabled actions published by Studio. Clicking an action sends it to the running Studio as **Studio Test Viewer**, so connected Broadcast outputs can play it. Studio still handles viewer access, cooldowns and Emergency Stop. This mode skips Twitch sign-in and the hosted relay. For custom Studio data directories or ports, set `TEMPEST_BRIDGE_TOKEN_FILE` to the running Studio's Bridge token file and `TEMPEST_BRIDGE_PORT` to its port. The preview server reads the token locally.
