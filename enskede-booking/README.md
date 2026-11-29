# Enskede Rackethall court booking

A small app that runs on your own computer. It logs in to Enskede Rackethall's booking system
and lets you see free courts, book courts and classes, and **reserve a court automatically**
the moment a time you want becomes free.

Enskede Rackethall uses **BRP Systems**, the company behind the **Go Active!** app. The app talks
to the same API as Go Active! and the web booking at
[enskederackethall.goactivebooking.com](https://enskederackethall.goactivebooking.com),
`https://enskederackethall.brpsystems.com/brponline/api/ver3`, so you **log in with your
Go Active! e-mail and password**.

## Run it

You need Node.js 18 or newer. There are no packages to install.

```sh
cd enskede-booking
npm start
```

Open <http://127.0.0.1:5173> and log in.

## What it does

- **Courts:** pick a sport (badminton, tennis, padel/pickleball, squash, pingis…) and a date to
  see every free court and time with prices. Click **Book** to reserve a court.
- **Payment:** Enskede requires online payment for courts. Booking reserves the court and opens
  BRP's own payment page (Swish/card) in a new tab. The booking is final once you pay.
  **Release** gives the court back if you change your mind. If nothing is left to pay (for example
  it's covered by a value card), you get a confirm link instead.
- **Classes:** see and book group activities.
- **My bookings:** list and cancel your bookings. Late cancellations may be charged.
- **Auto-book:** add rules such as "Tuesday 19:00, badminton kväll, prefer Bana 3, up to 14 days ahead".
  While the app runs, it checks every minute. When a matching court is free, it reserves it once
  per date and shows a **Pay / confirm** link (also printed in the terminal). Pay it promptly;
  BRP drops unpaid orders after a while. Turn on **Dry run** first to see what it would pick.
  "Bana 3" matches "Bana 03".
- **Advanced:** an API console for calling any BRP ver3 path.

### Unattended auto-booking

```sh
BRP_USERNAME=you@example.com BRP_PASSWORD='…' npm start
```

The app logs in at start-up and renews the session when it expires. Rules and settings are saved in
`config.json` (see `config.example.json`), and the auto-book log in `data/`. Your password is only sent
to BRP and is **never written to disk**. `config.json` and `data/` are git-ignored.

## How it talks to BRP

These endpoints come from the facility's own web booking code. The public ones (facilities,
services, courts, free times) were checked against the live API.

| What | Call |
|---|---|
| Log in | `POST /auth/login {username, password}` → token; `username` in the reply is your customer id |
| Renew | `POST /brponline/oauth/access_token?grant_type=refresh_token&refresh_token=…` |
| Sports/prices | `GET /products/services?businessUnit=1` (prices in öre) |
| Courts | `GET /products/services/{id}/resources?businessUnit=1` |
| Free times | `GET /products/services/{id}/suggestions?businessUnit=1&period.start=…&period.end=…` |
| Reserve | `POST /orders` → `POST /orders/{id}/items/services {serviceProduct, start, resource, quantity}` |
| Pay | `POST /services/generatelink/payment {order, returnUrl}` → `{url}` |
| Bookings | `GET/DELETE /customers/{id}/bookings/services`, `…/bookings/groupactivities` |

## Development

```sh
npm test                      # unit + end-to-end tests against a mock BRP server
node test/mock-brp.js         # mock BRP on :4010 (me@example.com / secret)
BRP_HOST=http://127.0.0.1:4010 npm start
```

Use this for your own bookings and follow the facility's booking and cancellation rules.
