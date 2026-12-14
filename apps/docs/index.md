# Getting started with Ispeachy

Ispeachy is an uptime monitor for one administrator. Deploy it to your own Cloudflare account or run it with Docker Compose. Check websites and APIs, receive heartbeats from scheduled jobs, and share selected results on a public status page.

## Set up your first check

1. [Deploy Ispeachy](deployment.md) with Docker Compose, Node or Cloudflare. If you already have an installation, open its base URL and sign in with the administrator email and password. There is no public signup or email verification.
2. Open **Monitors → Add monitor**. Choose **HTTP / HTTPS**, give the monitor a recognizable name and enter a public URL you control. Choose a read-only endpoint that returns a successful HTTP status.
3. Keep the 60-second interval and 5-second timeout for your first check. Select the application executor and choose **Save monitor**.
4. Open the monitor and choose **Test check** to inspect the response. A test does not update history. Wait for a scheduled check to confirm the monitor is **UP**.

For scripts and AI assistants, start with [API & automation](api.md). To change the dashboard language, see [English and German UI](localization.md).

## Choose what to monitor

| Question                                             | Monitor                                       |
| ---------------------------------------------------- | --------------------------------------------- |
| Does a web page return the right status or text?     | [HTTP / HTTPS](monitors.md)                   |
| Does an API return the expected data?                | [HTTP JSON](http-json.md)                     |
| Did a scheduled job report on time?                  | [Push heartbeat](monitors.md#push-heartbeats) |
| Can a client establish a connection?                 | [TCP](tcp.md) or [WebSocket](websocket.md)    |
| Does a DNS record match the expected value?          | [DNS](dns.md)                                 |
| Is the certificate valid and far enough from expiry? | [TLS](tls.md)                                 |
| Does a public host answer ping?                      | [ICMP](icmp.md)                               |

Use an [outbound agent](agents.md) to check from another location or when your application cannot run a protocol. Agents do not enable private-network checks. Review [destination security](operations.md#outbound-checks) before adding targets.

## Respond to problems

By [default](monitors.md#incident-thresholds-and-retries), two failed scheduled observations mark a monitor **DOWN**. One success restores **UP**. **Stale** means Ispeachy lacks a recent result, not that the service failed. Check the executor, DNS and network policy before investigating a target outage.

- In **Notifications**, create and [test a channel](operations.md#notification-configuration-and-troubleshooting), then select it when editing your monitor.
- [Schedule maintenance](maintenance.md) for planned outages. Use [alert dependencies](dependencies.md) to defer related alerts and [tags](organization.md) to manage groups.
- In **Status pages**, choose a title, slug and monitors. Review names and incident text for sensitive information before publishing. Open `/status/<slug>` while signed out to verify the public view. Published pages also provide [badges](badges.md) and [Prometheus metrics](metrics.md).
