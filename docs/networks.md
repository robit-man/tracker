# Room networks

The room uses independent rendezvous and transport adapters. Their status in
Settings → Room behavior & network details reflects actual connections.

| Network | Role |
| --- | --- |
| NATS | Encrypted rendezvous, byte relay and optional WebRTC signaling |
| MQTT | Independent encrypted control and byte relay fallback |
| Nostr | Independent encrypted control and byte relay fallback |
| WebTorrent / Trystero | Peer discovery and browser data channels |
| NKN | Independent routed overlay when direct privacy permits it |
| libp2p | Circuit-assisted browser discovery and WebRTC-upgraded peer transport |
| Waku | Encrypted room discovery, catalog, availability and retention controls |
| IPFS / Helia | Opt-in encrypted, content-addressed browser pins and Bitswap retrieval |

IPFS and libp2p share a transport stack; they are separate application roles,
not two wholly independent physical networks. Waku uses its own bootstrap peers,
Filter subscription and LightPush publication. It can bring up the room and
exchange libp2p addresses without the original carriers. Its queue is bounded
and replaces superseded presence/availability offers and state snapshots.
Targeted reverse kickoff has priority and cannot be replaced by ordinary presence. Media chunks, media
control tunnels and decoder demand never enter Waku.

libp2p control streams reuse the room’s signed envelopes. File/live binary frames
reuse the established authenticated binary sessions and scheduler. Frames are
length bounded, parsed across arbitrary stream boundaries and serialized with
backpressure. Byte-limited circuit connections are excluded from bulk route
selection; normal peers may upgrade to WebRTC. Privacy mode stops libp2p, NKN and WebRTC, including TURN connections, and keeps encrypted native broker routes. Existing room sources, download and media state are retained. Public global-storage discovery is paused to avoid exposing a persistent provider identifier. Room-local signing identities continue to authorize and verify content. Small encrypted control records are padded to 1 KiB boundaries; participants can still identify authored records and relay operators can observe network metadata.

Dependencies are version pinned and imported from public CDNs, as with the
existing single-file transport adapters. Public relay or CDN outages can leave
individual adapters degraded; no badge represents an availability guarantee.
The existing carriers continue running independently. Local pins survive reload
but serve only while their browser is open; public bootstrap nodes do not pin
users’ files for them.

Room uploads wait for local identity initialization before creating manifests or
catalog revisions. Discovery and availability can request a fresh catalog when
known sources advertise unknown files; requests are bounded to avoid reciprocal
loops. This also recovers a missed first hello across different carriers.

IPFS retrieval waits for a byte-capable connection to the signed locator's actual
provider, rather than treating any connected room peer as a block provider.
A targeted, authenticated presence request lets either end initiate the upgrade;
ordinary repeated presence preserves dial backoff. Saved locator addresses only
bootstrap unknown providers, so older records cannot overwrite live presence.
A pin is advertised only after its metadata is durable.

Global storage multiplexes a separate deployment-scoped directory and addressed
inboxes through the pinned NATS, MQTT and Nostr adapters. Its nonextractable
Ed25519 identity is separate from room actors and node identities. Anonymous
providers never signal direct peers; mutual opt-in can add WebRTC, subject to the
room’s privacy policy. Waku remains a control plane and public libp2p circuits
remain unsuitable for bulk storage; global bytes use the established broker
carriers rather than depending on those constrained paths.

The pinned nostr-tools 2.25.2 `subscribeMany` API accepts a Filter object. Both
room and global subscriptions use that shape; global readiness reflects actual
connected relays. Addressed bulk retries prefer the relay that most recently
delivered a verified packet from that provider, then try the other carriers.

## Transport parity and pacing

Downloads use the same acknowledged chunk approach as the TTY upload lanes.
Each source has an independent queue of requested indices. A pending send on
one carrier cannot hold up later work on another carrier. Receiver windows
grow from actual path capacity and verified delivery rates within a bounded
memory budget. A failed reservation returns the missing index to the scheduler.
Receipts are sent after the encrypted chunk cache transaction commits, and
duplicate requests for acknowledged indices are retired. Final verification
still uses the original signed manifest and SHA-256 chain, including files
created by older Tracker versions.

NATS, MQTT and Nostr connect independently at room startup, with WebRTC,
NKN, libp2p and configured signaling gateways promoted as demand warrants. Torrent discovery and bounded NATS-signaled peer negotiations warm up before a download, with capability-negotiated Trickle ICE for upgraded peers. Older peers continue exchanging gathered SDP. [RFC 8838](https://www.rfc-editor.org/rfc/rfc8838.html).
The NATS and MQTT SDKs use the same pinned versions as TTY. NATS subscriptions
flush before announcements, permission failures remove the path from available
byte routes, and transient disconnects reconnect independently. Both native
brokers carry compact authenticated binary records for upgraded download
peers. MQTT has per-actor inboxes and bounded fragments that can arrive out of
order, avoiding nested Base64 encoding and whole-room binary broadcasts.
Legacy peers retain the earlier wire format. MQTT waits for PUBACK, Nostr
limits its acknowledged publication batches, and WebRTC respects the
negotiated SCTP size and buffered-amount drain signal. [NATS protocol](https://docs.nats.io/reference/protocols/client),
[MQTT 3.1.1 specification](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html),
[WebRTC data channels](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels).

| Additional room path | Implementation and reference |
| --- | --- |
| STOMP 1.2 | Receipt-confirmed subscriptions and publishes, bounded text frames. [Specification](https://stomp.github.io/stomp-specification-1.2.html) |
| Centrifugo | JSON connect, subscribe and publish acknowledgements with protocol pong handling. [Client protocol](https://centrifugal.dev/docs/transports/client_protocol) |
| HTTPS, SSE | Batched writes and immediate long-poll or event-stream delivery through the optional Tracker relay. [HTTP streaming and long polling](https://www.rfc-editor.org/rfc/rfc6202.html), [Prefer](https://www.rfc-editor.org/rfc/rfc7240.html) |
| Independent WebSocket | Persistent, acknowledged pub/sub through the same optional relay. [WebSocket specification](https://www.rfc-editor.org/rfc/rfc6455.html) |
| WebSocket, Waku, Zenoh, Matrix, libp2p signaling | Opt-in Trystero 0.27 WebSocket signaling gateways. Subsequent data uses WebRTC with 16,000-byte inline action records. [Trystero signaling strategies](https://trystero.dev/docs/signaling-strategies/), [action framing](https://trystero.dev/docs/actions/) |
| Firebase and Supabase signaling | Opt-in provisioned RTDB/Realtime projects, using the same WebRTC data path. [Firebase](https://firebase.google.com/docs/database/usage/optimize), [Supabase](https://supabase.com/docs/guides/realtime/broadcast) |
| Native WebRTC and NATS | Negotiated binary records, browser drain notifications and broker payload bounds. [WebRTC](https://www.w3.org/TR/webrtc/), [NATS protocol](https://docs.nats.io/reference/protocols/client) |

### Provisioned endpoints

The default NATS, MQTT and Nostr brokers and built-in peer transports are available automatically. Additional provisioned endpoints use the same transport configuration format as TTY. Native NATS, MQTT and Nostr routes supplement the defaults, and native NATS, MQTT, Nostr and torrent provider lists can be imported. NATS servers must share the room subjects or cluster when configured as alternatives. Additional gateways and projects require their own permissions, capacity and operating quotas. Open **Settings & identity → Room behavior &
network details → Additional transport endpoints**, save a configuration and
reopen Tracker. An operator can also set the `tracker-transport-config` JSON
script in a hosted copy of the page. Example configuration, replacing the
example hosts with actual provisioned endpoints:

```json
{
  "providers": [
    {"type":"websocket","urls":["wss://signal.example.net/signal"]},
    {"type":"waku","urls":["wss://signal.example.net/v1/waku"]},
    {"type":"zenoh","urls":["wss://signal.example.net/v1/zenoh"]},
    {"type":"matrix","urls":["wss://signal.example.net/v1/matrix"]},
    {"type":"libp2p","urls":["wss://signal.example.net/v1/libp2p"]},
    {"type":"firebase","url":"https://project.example.net"},
    {"type":"supabase","url":"https://project.supabase.co","key":"public-client-key"}
  ],
  "routes": [
    {"type":"nats","url":"wss://nats.example.net"},
    {"type":"mqtt","url":"wss://mqtt.example.net/mqtt"},
    {"type":"nostr","url":"wss://nostr.example.net"},
    {"type":"stomp","url":"wss://broker.example.net/stomp"},
    {"type":"centrifugo","url":"wss://broadcast.example.net/connection/websocket"},
    {"type":"https","url":"https://relay.example.net"},
    {"type":"sse","url":"https://relay.example.net"},
    {"type":"websocket","url":"wss://relay.example.net"}
  ]
}
```

The STOMP broker must admit subscriptions and publications on the derived
room topic under `/topic/`. The Centrifugo broker must admit that derived
channel. Signaling gateways must support Trystero 0.27 and permit the page's
origin. Supabase configuration must contain its public client key. Peer
signaling is blocked by Tracker's relay-only privacy mode, as are the existing
WebRTC and NKN peer paths.

The optional HTTP, SSE and WebSocket service is `scripts/tracker-relay.mjs`.
Install its pinned dependency with `npm ci --prefix scripts`, and run it with
`node scripts/tracker-relay.mjs`. It binds to loopback on port 8787 (adjustable
with `PORT`). An operator TLS reverse proxy or named Cloudflare Tunnel can
expose the service's `/v1/tracker/` path. Cloudflare Quick Tunnels have specific
SSE limitations. The service relays opaque encrypted room frames with bounded
subscriber queues, two-second pending reads and bounded write admission. It
has no file storage, room secret or signing key. Different protocols through
one instance share the same backend failure domain; independent instances
provide redundancy across failures. Global storage keeps its existing separate
NATS/MQTT/Nostr directory and admission policy.

See the [TTY transport audit](https://github.com/robit-man/tty/blob/main/docs/transport-optimization.md)
for the related MQTT, Nostr, NKN, ICE/TURN, Waku, Zenoh, Matrix and libp2p
protocol documentation and operating constraints.

### Qualification

In a controlled Chromium test with actual NATS, MQTT and native WebRTC,
Tracker transferred a 501,776,975-byte (958-chunk) fixture and verified its
complete SHA-256 root in approximately 21 seconds, including a second cache
verification. Both brokers delivered verified data before MQTT was
interrupted, and verified NATS bytes continued within 32 ms. A separate
64 MiB transfer continued through a NATS interruption. Both tests observed
zero HTTP 429 responses. The source-side queue regression also verifies that a
blocked chunk cannot delay independent later requests.

A controlled Chromium test transferred and hash-verified a 1 MiB file over
actual HTTPS, SSE, WebSocket, ActiveMQ STOMP and Centrifugo services. The revised
HTTPS and SSE transfers completed in 172 and 171 ms, following an earlier
6.3-second retry stall. WebSocket, STOMP and Centrifugo completed in 131, 187
and 146 ms. A separate 8 MiB two-relay transfer continued delivering verified
bytes 24 ms after its HTTPS relay was shut down and finished with an identical
file hash. An additional sustained 64 MiB (128-chunk) run verified output from both
independent HTTPS and WebSocket paths before cutting HTTPS. Further verified
bytes arrived over the remaining route within 52 ms; the full file hash
matched. These tests observed zero HTTP 429 responses. A real browser WebRTC
channel transferred 6 MiB with approximately 25% fewer wire bytes using the
new negotiated binary format, with both legacy and binary delivery verified.
Timing depends on the network, browser and congestion state.

The five configured WebSocket signaling strategy names were also exercised
with a pinned Trystero 0.27 relay and real WebRTC transfers. The separate
Waku/Zenoh/Matrix/libp2p gateway deployments need compatible endpoints and
origin admission. Firebase and Supabase require provisioned projects and were
not qualified against external accounts. Public broker quotas and external
provider outages remain outside Tracker's control.
