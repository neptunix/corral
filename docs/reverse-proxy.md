# corral behind a reverse proxy: an example with Caddy and Google sign-in

This is one way to open corral from a phone or another computer. Caddy terminates HTTPS and
[oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) asks for a Google sign-in, both on the machine
that runs corral. corral itself does not change: it still listens on `127.0.0.1` only.

If you only want to reach your sessions from the Claude app, use the
[phone gateway](../README.md#phone-gateway) instead: it needs no proxy and no open port. A VPN between
your own devices avoids the open port, but the proxy still has to send corral the headers below.

> **Everyone you let in gets a terminal on this machine.** corral has no accounts and no read-only
> mode. Allow only your own address, and turn on two-factor authentication for it.

```
phone ── HTTPS :443 ──> Caddy ──┬─ /oauth2/*  ──> oauth2-proxy 127.0.0.1:4180
                                └─ all else ──> signed in? ──> corral 127.0.0.1:8787
```

Checked with Caddy 2.11.9 and oauth2-proxy 7.15.6. The examples use `corral.example.com`; put your own
name in its place everywhere.

Install both programs first. On macOS: `brew install caddy oauth2_proxy`. On Linux: Caddy's own package and
the oauth2-proxy release binary.

## 1. Name and port

- Point a DNS name at the machine. Behind a home router that is the router's public address (use
  dynamic DNS if it changes), with TCP port 443 forwarded to the machine.
- Forward nothing else. Ports 4180 and 8787 must not be reachable from the network.

## 2. A Google OAuth client

In the Google Cloud console create an OAuth client of type **Web application** with this redirect URI:

```
https://corral.example.com/oauth2/callback
```

A new project asks you to set up the consent screen first; choose the audience **External** and add
your own address as a test user. Keep the client ID and secret for steps 3 and 4.

## 3. Secrets

Keep these files outside any git repository. That includes `~/.corral`, which corral makes one.
`emails` lists who may sign in, one address per line.

```bash
umask 077
mkdir -p ~/.config/corral-proxy && cd ~/.config/corral-proxy
dd if=/dev/urandom bs=32 count=1 of=cookie_secret 2>/dev/null
echo 'you@example.com' > emails
printf 'Client secret: ' && read -rs SECRET && printf %s "$SECRET" > client_secret && unset SECRET
```

## 4. oauth2-proxy

`~/.config/corral-proxy/oauth2-proxy.cfg`, with absolute paths:

```toml
provider = "google"
client_id = "<client id>"
client_secret_file = "/absolute/path/to/corral-proxy/client_secret"
redirect_url = "https://corral.example.com/oauth2/callback"
authenticated_emails_file = "/absolute/path/to/corral-proxy/emails"

http_address = "127.0.0.1:4180"
reverse_proxy = true
trusted_proxy_ips = ["127.0.0.1/32"]
upstreams = ["static://200"]
skip_provider_button = true

cookie_name = "__Host-corral"
cookie_secret_file = "/absolute/path/to/corral-proxy/cookie_secret"
cookie_secure = true
cookie_samesite = "lax"
cookie_expire = "168h"
```

Do not set `email_domains = ["*"]`: it lets in every Google account.

## 5. Caddy

`~/.config/corral-proxy/Caddyfile`:

```caddyfile
{
	admin off
	# Without this a stop or restart waits for open pages and terminals.
	grace_period 5s
	auto_https disable_redirects
	servers {
		protocols h1 h2
	}
}

corral.example.com {
	header Content-Security-Policy "frame-ancestors 'none'"
	tls {
		issuer acme {
			disable_http_challenge
		}
	}

	route {
		# Must come before the Origin rewrite below.
		@foreign {
			header Origin *
			not header Origin https://corral.example.com
		}
		respond @foreign 403

		handle /oauth2/* {
			reverse_proxy 127.0.0.1:4180 {
				header_up X-Real-IP {remote_host}
				header_up X-Forwarded-Uri {uri}
			}
		}

		handle {
			forward_auth 127.0.0.1:4180 {
				uri /oauth2/auth
				header_up X-Real-IP {remote_host}
				@error status 401
				handle_response @error {
					@page header Sec-Fetch-Mode navigate
					redir @page /oauth2/sign_in?rd={uri}
					respond 401
				}
			}
			reverse_proxy 127.0.0.1:8787 {
				header_up Host 127.0.0.1
				header_up Origin http://127.0.0.1:8787
				stream_timeout 24h
			}
		}
	}
}
```

Why it is written this way:

- **`route` keeps the order.** Caddy otherwise sorts directives itself, and here the order is the
  protection: refuse a foreign `Origin`, then check the sign-in, then rewrite the headers.
- **The `Origin` check replaces corral's own.** corral accepts terminals and uploads only from its
  loopback address. The rewrite satisfies that check for every request, so Caddy has to refuse other
  sites first.
- **Only page loads go to the sign-in page.** Background requests get a 401.
- **`stream_timeout 24h`** closes an open terminal once a day. It reconnects by itself, which checks the
  sign-in again. If the sign-in has expired, reload the page.
- **The certificate** is obtained and renewed over port 443, so port 80 stays closed.
- If corral runs on another port, change it in both places in the last block.

Caddy passes WebSocket upgrades and does not limit upload size by default. Another proxy may need both
set explicitly.

## 6. Run it

corral must already be running. Start each of these in its own terminal:

```bash
oauth2-proxy --config ~/.config/corral-proxy/oauth2-proxy.cfg
caddy run --config ~/.config/corral-proxy/Caddyfile
```

Both stop when you close their terminal, and access closes with them. For permanent access run them as
services.

On Linux an ordinary user may not listen on port 443, so use the service from Caddy's package instead of
`caddy run`:

```bash
sudo cp ~/.config/corral-proxy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl restart caddy
```

Repeat both after every change. Use `restart`: `admin off` switches `reload` off.

## 7. Check it before you rely on it

From another network, without signing in:

```bash
U=https://corral.example.com
curl -s -o /dev/null -w '%{http_code}\n' $U/api/state
curl -s -o /dev/null -w '%{http_code}\n' -H 'Sec-Fetch-Mode: navigate' $U/
curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://evil.example' $U/api/state
curl -s -o /dev/null -w '%{http_code}\n' --http1.1 -H 'Connection: Upgrade' \
  -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' $U/api/sessions/x/y/attach
```

Expected, in this order: 401, 302, 403, 401. The last one must never be 101.

Then:

- Stop oauth2-proxy and repeat the first request: it must answer 502, not data.
- Sign in with an account that is not in `emails`: it must be refused.
- Sign in with yours, open a session, type into it and upload a file.

## Good to know

- **A lost phone** stays signed in for up to seven days (`cookie_expire`). First sign that phone out in
  your Google account, or Google may let it in again without a password. Then make a new `cookie_secret`
  with the `dd` line from step 3 and restart oauth2-proxy and Caddy. This signs everyone out and closes
  open terminals.
- **Removing an address from `emails`** does not close a terminal that is already open. Restart Caddy.
- **The name becomes public** in certificate transparency logs, so expect scanners. They should see
  nothing but the sign-in.
- **The computer has to be awake.**
