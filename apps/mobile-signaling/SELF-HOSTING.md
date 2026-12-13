# Self-hosted signaling for the Muster mobile app

[简体中文](SELF-HOSTING.zh-CN.md) · [Prepare](#2-get-the-source-and-create-a-key) · [Cloudflare](#3a-deploy-to-cloudflare) · [Your server](#3b-deploy-to-your-server) · [Desktop settings](#4-fill-in-the-two-desktop-fields) · [Troubleshooting](#troubleshooting-and-restoring-defaults)

**On the same Wi-Fi?** Generate a pairing code using the computer's local address. For connections across networks, desktop installations already try the official service. Neither option requires a deployment key.

Host your own service if you want to manage pairing or if either device has trouble reaching the official service. Signaling helps the phone and computer find each other. Messages and files still travel directly over an encrypted connection. **This guide sets up signaling only.** If your network blocks direct connections, a Node server operator can also enable [optional TURN relay support](REGIONAL.md#配置可选的-turn-中继) (in Chinese). A saved configuration replaces the official service on this computer until you remove it.

## 1. Choose one option

- **A · Cloudflare**. You have a Cloudflare account and both devices can reach Workers. No server rental required. If your phone cannot reach `workers.dev`, another Worker under that domain may have the same problem.
- **B · Your own server**. You have a public server and a domain, and can manage DNS, HTTPS and WebSockets. The example uses a Linux server. Your desktop can run Windows, macOS or Linux.
- **Already have an administrator?** Ask your trusted administrator for the HTTPS address and deployment key and skip to step 4.

## 2. Get the source and create a key

On your computer for A or your server for B, install [Node.js](https://nodejs.org/) 22.12 or later with npm. Download and extract the [Muster source](https://github.com/zhanghexie/muster-console) via Code → Download ZIP. Keep the full tree, including `packages/mobile-protocol`. Open a terminal in the folder containing `apps` and `scripts`. On Windows, use Command Prompt.

**A**. Install the signaling project's dependencies. You can skip building the desktop app.

```sh
cd apps/mobile-signaling
npm ci
```

**B**. On your server, use a regular user account and a new, private directory separate from the desktop installation.

```sh
mkdir -m 700 ~/muster-signal
cp scripts/mobile-rendezvous.mjs ~/muster-signal/
cd ~/muster-signal
npm init -y
npm install --ignore-scripts ws@8.21.3
```

**Both options**. Stay in the directory you just entered. Run the command below once to create a hidden file called `.dev.vars.production`. An `EEXIST` error means the file already exists and was left intact.

```sh
node -e "const key=require('node:crypto').randomBytes(32).toString('hex');require('node:fs').writeFileSync('.dev.vars.production','MUSTER_MOBILE_RENDEZVOUS_KEY='+key,{flag:'wx',mode:0o600})"
```

Open the file in a text editor. **The 64 characters after the equals sign** are your deployment key. Store them in a password manager. Only the service and trusted computers need this key. The phone scans a QR code. Keep the file out of Git, public web folders and group chats.

## 3A. Deploy to Cloudflare

In `apps/mobile-signaling`, run the first command, sign in and approve the browser prompt, then run the second command. Check that your account has no existing Worker named `muster-mobile-signaling` to avoid replacing a deployment.

```sh
npx wrangler login
npm run deploy -- --secrets-file .dev.vars.production
```

If prompted, create your Workers subdomain. Copy the HTTPS address from the output, such as `https://muster-mobile-signaling.your-name.workers.dev`. Continue to step 4. Keep the same account, Worker name and key for updates.

## 3B. Deploy to your server

Point a DNS A record for your subdomain (for example, `signals.example.com`) at your server's public IPv4 address. Allow incoming TCP 80 and 443 in the cloud security group and server firewall. Add an AAAA record only if IPv6 works. **Keep 7951 private. Never forward the desktop web port 7950 to the internet.**

In `~/muster-signal`, start the service.

```sh
node --env-file=.dev.vars.production mobile-rendezvous.mjs
```

When you see `Listening on 127.0.0.1:7951`, keep the terminal running. Open a second terminal on that server and [install Caddy](https://caddyserver.com/docs/install) with its system service. If you have an HTTPS reverse proxy, route the hostname to `127.0.0.1:7951`, preserving paths, WebSocket upgrades, `Authorization` and `X-Muster-Host-Id`.

For Caddy, add this site to `/etc/caddy/Caddyfile`, replacing the example domain with your own. Keep any existing sites.

```caddyfile
signals.example.com {
    reverse_proxy 127.0.0.1:7951
}
```

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Your address is `https://signals.example.com` with your domain substituted. [Caddy obtains a certificate automatically](https://caddyserver.com/docs/quick-starts/reverse-proxy). After testing, run Node under a service manager so phones can reconnect after you close the terminal. See the systemd example at the end.

## 4. Fill in the two desktop fields

On your phone, open the HTTPS address with `/mobile/v1/connect` appended. Expect `{"error":"method"}` (HTTP 405). The browser reached an endpoint that accepts only POST. The root address alone may return 404. This checks neither the key nor direct connectivity.

On the desktop, go to **Settings → Remote access → Muster mobile app → Self-hosted signaling**. If configured, the fields appear under Internet signaling.

1. **Internet signaling address**. Enter just the HTTPS origin, such as `https://signals.example.com`. Remove the test path `/mobile/v1/connect`.
2. **Deployment key**. Paste only the value after the equals sign from step 2. Web access tokens, pairing links and Cloudflare API tokens will not work.
3. Click **Save signaling configuration**. Wait for **Internet signaling is connected** to confirm registration. Saving invalidates any pending pairing code.

## 5. Test across networks

Keep the computer awake and online with Muster running. Turn off Wi-Fi on the phone and test over cellular with VPN off. Use a separate connection for the computer, independent of the phone's hotspot.

- **New phone**. Choose your HTTPS address on the computer (automatic if it is the only option) and generate a pairing code. On the phone, open Workspaces → Add device and scan within two minutes. Approve pairing on the computer. If the code says local network only, wait for registration and generate a new one.
- **Already paired**. Keep your phone connected through the old service or local network during the switch so it learns the new address. If the old address is gone, reconnect on the same local network first. Pair again only if that fails.

Send a new message, verify it arrives on the computer and check for a new reply on the phone. Close and reopen the phone app to check reconnection. Older messages can come from the offline cache.

## Troubleshooting and restoring defaults

- **Test address unreachable**. Check DNS, certificate, port 443 and both networks. For a 502, check the Node process and proxy destination. Do not ignore certificate errors.
- **Saved but signaling unavailable**. Verify the key and deployment address. Check that the proxy permits WebSocket upgrades on `/mobile/v1/host`. If managed by the launch environment, check `MUSTER_MOBILE_RENDEZVOUS_URL` and `MUSTER_MOBILE_RENDEZVOUS_KEY`. Remove both and restart to use the desktop editor.
- **Key cannot be saved**. Use your original Windows account, unlock Keychain on macOS or enable and unlock Secret Service or KWallet on Linux.
- **Computer responded but direct connection failed**. Try another Wi-Fi or cellular connection or return to the same network. Hosting signaling changes only the signaling service. Initial HTTPS pairing still uses the default Cloudflare STUN service to discover public addresses.
- **Restore defaults**. While the phone is connected, click Remove signaling configuration. Desktop installations return to the official service and keep paired devices. Verify reconnection before retiring the old service. If a key leaks, replace it on the service and all trusted computers.

## Optional · Start option B automatically after a reboot

As the same regular user on the server, run `whoami`, `pwd` and `command -v node` to get your username, project folder and absolute Node path. Stop the foreground test process with Ctrl+C. Create the service file with `sudoedit /etc/systemd/system/muster-signal.service`, replacing the sample username and paths below.

```ini
[Unit]
Description=Muster mobile signaling
After=network.target

[Service]
User=alice
WorkingDirectory=/home/alice/muster-signal
ExecStart=/usr/bin/node --env-file=.dev.vars.production mobile-rendezvous.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now muster-signal
sudo systemctl status muster-signal
```

Check for `active (running)`, then repeat the checks in steps 4 and 5. If it fails, inspect the logs with `sudo journalctl -u muster-signal -n 30`.
