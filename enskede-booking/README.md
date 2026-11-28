# Enskede Rackethall court booking

A small app that runs on your own computer. It logs in to Enskede Rackethall's booking system
and lets you book courts and classes. It can also **book automatically** as soon as a time you
want becomes free.

Enskede Rackethall uses **BRP Systems**, the company behind the **Go Active!** app. This app talks
to the same BRP online API (`/brponline/api/ver3`) as Go Active!, so you **log in with your
Go Active! e-mail and password**.

## Run it

You need Node.js 18 or newer. There are no packages to install.

```sh
cd enskede-booking
npm start
```

Open <http://127.0.0.1:5173> and log in.

The app finds the BRP booking host from enskederackethall.se by itself. If that fails, open
**Booking host** on the login screen and enter it, or start the app with `BRP_HOST=xxxx.brpsystems.com npm start`.

## What it does

- **Courts:** pick a sport/service and a date to see free times, then book with one click.
- **Classes:** see and book group activities.
- **My bookings:** list and cancel what you have booked.
- **Auto-book:** add rules such as "Tuesday 19:00, badminton, prefer Bana 3, up to 14 days ahead".
  While the app runs, it checks every minute and books the first matching free time, once per date.
  Turn on **Dry run** first to see what it would book without booking anything.
- **Advanced:** *Probe endpoints* shows which court endpoints the facility answers. The API console
  calls any API path, and *Endpoint overrides* change the paths the app uses.

### Unattended auto-booking

To keep booking without the browser open, for example on an always-on machine:

```sh
BRP_USERNAME=you@example.com BRP_PASSWORD='…' npm start
```

The app logs in at start-up and logs in again whenever the session expires. Rules and settings
are saved in `config.json` (see `config.example.json`). Your password is only sent to BRP and is
**never written to disk**. `config.json` and `data/` are git-ignored.

## Court endpoints: please check

Logging in and booking classes use well-established BRP ver3 endpoints. Court ("resource")
booking differs between BRP set-ups, and these defaults could not be checked against Enskede's
live system while building this app:

| Purpose | Default |
|---|---|
| Court services | `GET /businessunits/{businessUnit}/products/services` |
| Free times | `GET /businessunits/{businessUnit}/services/{service}/slots?period.start=…&period.end=…` |
| Book | `POST /customers/{customerId}/bookings/services` |
| Cancel | `DELETE /customers/{customerId}/bookings/services/{bookingId}` |

If the Courts tab shows an error, follow these steps:

1. Open **Advanced → Probe endpoints** to see which paths answer with data.
2. Or open the facility's web booking in your browser with DevTools → Network open, book a court,
   and note the `/brponline/api/ver3/...` requests it makes.
3. Put the right paths in **Endpoint overrides**, for example
   `{"courtSlots": "GET /businessunits/{businessUnit}/resources/{service}/schedule?date={date}"}`.
   The available placeholders are `{businessUnit}`, `{customerId}`, `{service}`, `{date}`, `{start}`,
   `{end}`, and, in `bookCourtBody`, `{id}` and `{resource}`.

## Development

```sh
npm test                      # unit + end-to-end tests against a mock BRP server
node test/mock-brp.js         # mock BRP on :4010 (me@example.com / secret)
BRP_HOST=http://127.0.0.1:4010 npm start
```

Use this app for your own bookings, and follow the facility's booking and cancellation rules.
Late cancellations and no-shows may be charged.
