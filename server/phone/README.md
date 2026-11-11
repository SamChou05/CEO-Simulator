# Private phone access

Relay can manage a temporary [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) connection from an interactive terminal. The usual loopback and SSH option still works. Neither option exposes the main Relay port.

1. Sign the computer and phone into Tailscale using the same personal account. Use untagged devices. Install the current `tailscale` CLI on the computer and enable MagicDNS and HTTPS for the tailnet. Review [certificate privacy](https://tailscale.com/docs/how-to/set-up-https-certificates) first. HTTPS certificate issuance can put the computer’s full DNS name in a public transparency log.
2. Leave tailnet HTTPS port 9443 free. After building Relay, start it with `RELAY_PHONE_TAILSCALE=1 npm start`. Relay binds a separate phone listener on an available loopback port and starts a foreground Serve session. It never requests public Funnel access.
3. On the phone, open the exact HTTPS address printed by Relay. Type `pair` in the computer terminal and enter the code on the phone within two minutes. Keep the tab open. The session lasts up to 15 minutes. A new code revokes the previous session.
4. To end access, choose **Disconnect** or type `unpair`. Quitting Relay also stops the foreground Serve session. If the tunnel stops unexpectedly, restart Relay to establish a new connection.

A paired phone can see project names, activity counts and eligible checked reports. It can pause queues and accept eligible results after a separate confirmation. Use the computer for command approvals, terminal access and resuming work. Alerts depend on the browser and an active tab.

If the address never appears, check `tailscale status`, `tailscale serve status` and HTTPS configuration. Relay refuses to reuse an occupied port or proceed without a matching Tailscale owner. Leave existing Serve configurations intact. Never expose the main Relay server through a proxy.

## Verify before relying on it

The [offline tests](../../test/phone-serve.test.mjs) exercise real loopback HTTP and terminal processes with a simulated Tailscale CLI. On a physical phone, also check pairing, alert delivery, a paused queue, a checked result and revocation on a disposable project. Confirm a different tailnet user cannot open the page. Stop Relay and verify that the temporary route has disappeared with `tailscale serve status`.
