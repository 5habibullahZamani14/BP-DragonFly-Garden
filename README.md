# BP Dragonfly Garden Cafe Ordering and Management System

This is the ordering and management system built for BP Dragonfly Garden Cafe Ordering and Management System, a small farm-to-table
cafe. The system lets customers browse the menu and place orders from their table by scanning a
customer table QR code, gives staff a live operational view after secure login, and provides a
payment counter and manager dashboard that require username/password authentication and
server-issued JWT sessions held in HttpOnly cookies.

Core ordering and management run on the local Wi-Fi network inside the cafe. Optional email
and cloud-backup integrations, and downloading code updates, require internet access. The
application targets Windows and macOS computers with Node.js installed. This project is
developed on Windows; validate the full install and printer workflow on the target Mac
before using it in service.

---

## How the system works

When a customer sits down, they connect their phone to the cafe's local network and scan the
QR code printed on their table. The QR code opens the web application in their browser; it
does not itself connect the phone to Wi-Fi. From there they can browse the menu, add items
to a cart, and place an order. The order is visible to
staff handling order fulfillment, and they can update its status as it moves from queued to
preparing to ready.

Payment counter staff sign in with their employee ID and private six-digit PIN and receive a
server-issued session cookie before they can view unpaid orders and process payments. Managers
assign or reset PINs from **Management → Employees**; existing cashier accounts must be provisioned
once before their next sign-in. PINs are stored as bcrypt hashes and never returned by employee
management APIs. Five incorrect PIN attempts lock that employee account for 15 minutes, in
addition to an IP-based login rate limit. Payment-counter sessions last up to 12 hours. The
restaurant manager signs in
with their username and password and receives a separate manager session cookie to manage
employees, inventory, system settings, and logs.

The employee PIN is a quicker, manager-controlled sign-in method, not a stronger secret than a
long, unique password: six digits have only one million possible combinations. Employees should
keep their PIN private and managers should assign a different PIN to each cashier. Per-employee
lockout and IP-based rate limiting slow online guessing, while bcrypt protects stored PIN hashes;
neither makes a short PIN suitable for reuse or sharing. Manager accounts continue to use
username and password authentication.

## Finance, expenses, and report history

The manager's **Finance** view includes customer feedback, staff-help request patterns,
order-type popularity over time, and inventory burn-rate/restock forecasts. Forecasts use recent
paid sales and current recipes; they are estimates, not guaranteed depletion dates.

The calendar-month summary shows recorded item sales, estimated ingredient cost, estimated gross
profit, manager-entered expenses, and an estimated result after those expenses. Paid item sales
are grouped by order date and calculated from item quantities and recorded sale prices; service
charges, taxes, and bill-rounding adjustments are not part of that item-sales figure. Ingredient
cost uses the recipes and inventory unit costs configured now, not a historical cost snapshot
from when each order was sold. Incomplete recipes or missing unit costs can understate cost.
These are operational estimates, not an audited accounting statement or verified net profit.
Expense entries should cover costs not already represented by the recipe-based ingredient
estimate: recording the same ingredient purchase as an expense can count it twice. Managers can
add or remove entries in **Finance**; both actions leave an audit event in **Management → Logs**.

Daily sales report status changes are also recorded in **Management → Logs → Reports**. The
`daily_sales_receipt_logs` table remains the authoritative report-status record; the Grand
Archive contains transition events for discovery and audit, not a second copy of the complete
report. Archived orders remain available to finance reporting alongside eligible live orders.

### Bills, payroll plans, and reminders

In **Management → Finance → Bills, payroll, and payment reminders**, add rent, electricity,
water, gas, payroll, insurance, permits/licences, taxes, loans, or other planned costs. Set a
one-time, monthly, quarterly, or yearly due schedule; amounts can be marked as estimates.
The manager can edit each item and independently switch tracking, manager reminders, and
month-end forecast inclusion on or off. Disabled and completed items are kept in a collapsed,
lower-emphasis section rather than deleted.

The manager notification tray includes enabled bills inside their reminder window. Reminders
are refreshed at sign-in, when finance data changes, and hourly while the manager application
is open and signed in. They are in-app reminders only: the system does not currently send
email, SMS, push notifications, or reminders while it is shut down.

Month-end projected expenses combine expenses already recorded for the month with the planned
amounts of enabled, forecast-included obligations due by month-end. Overdue unpaid obligations
are included. To avoid counting a bill twice, use **Record payment** on its obligation when it
is paid; enter the actual amount. This creates a normal expense entry and advances a recurring
schedule, or completes a one-time item. If the payment was recorded by mistake, removing its
generated expense reverses the latest schedule occurrence and leaves an audit event. Manual
expense entries remain available for costs that are not tracked as obligations.

Payroll obligations are manually planned; they are not automatically calculated from employee
salary or bonus records. Forecasts are only as reliable as the amounts and due dates entered.
This feature does not initiate bank payments, verify bills, calculate tax liabilities, or
replace bookkeeping/payroll software.

## Product scope decision

The manager chatbot (DragonBot) was an optional bonus feature and has been removed from the
current application at the restaurant owner's request. The owner felt it added unnecessary
weight and slowed the system. The separate customer-feedback analysis feature remains available.

The restaurant owner also decided not to use Raspberry Pi hardware. Its Linux interface was
not convenient for restaurant operations, and the device was difficult to reach and update.
Pi-specific launchers, Linux deployment instructions, and unused Linux-only printer
discovery helpers have been removed. Shared application features remain in place, and the
macOS printer path uses installed CUPS queues; validate the full install and printer workflow
on the target Mac before relying on it. Historical internship reports, learning summaries,
and logbooks are retained unchanged as archival records; they are not current installation
instructions.

---

## Project structure

```
BP-DragonFly-Garden/
  frontend/                  React 18 + Vite + TypeScript frontend application
    src/
      components/garden/     All main view components (customer, payment, management)
      lib/                   API client, WebSocket hook, accessibility context, shared types
      pages/                 Top-level route pages
  restaurant-system/
    backend/                 Node.js + Express backend API server
      src/
        controllers/         Business logic for each feature area
        routes/              HTTP route definitions
        middleware/          Request validation and role-based access control
        database/            SQLite schema, seed data, and database connection
        services/            Printer, backup, and other integrations
        utils/               Shared helper utilities
        constants/           Shared constants (order statuses, etc.)
```

---

## Technology stack

**Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Shadcn UI components, TanStack Query,
React Router, WebSocket (native browser API).

**Backend:** Node.js, Express 5, SQLite (sqlite3), WebSocket (ws), QRCode generation, Resend
(email service for password reset), dotenv.

---

## Running locally for development

Use Node.js 20.9 or newer. Open two terminal windows.

**Terminal 1 — Backend:**
```
cd restaurant-system/backend
npm ci
npm run dev
```
The backend starts on port 5000 by default. It creates and seeds the database automatically
on first run.

**Terminal 2 — Frontend:**
```
cd frontend
npm ci
npm run dev
```
The frontend dev server starts on port 3000. It proxies API requests to the backend at
port 5000, so both must be running at the same time during development.

Open http://localhost:3000 in your browser. Customers enter by scanning a table's QR code,
which contains a unique credential; placeholder links such as `?qr=table-1` are rejected.
Staff and manager access uses dedicated login screens and requires valid credentials plus
a server-issued session.

---

## Environment variables

The backend reads from `restaurant-system/backend/.env`. Copy `.env.example` to `.env` and
fill in the values before starting the server. `JWT_SECRET` is required for secure
authentication; `PORT` defaults to 5000. `RESEND_API_KEY` is needed only for the password
reset email feature.

Security-sensitive variables (required)

- `JWT_SECRET`: a long random secret used to sign manager JWTs and reset tokens. The backend
  will refuse to start if this is not set. Generate one with e.g. `openssl rand -hex 32`.
- `RESET_BASE_URL` (optional): fallback absolute app URL used only when a password-reset request has no browser `Origin` header. Normal browser requests use the address the manager opened the app from, so a changing LAN IP does not need to be configured here.

Notes:
- Manager passwords are stored hashed with `bcrypt`. On first login, any legacy plaintext
  password will be migrated automatically to a secure bcrypt hash.

Security recommendations:
- Replace placeholder service keys in `restaurant-system/backend/.env` before deploying. `RESEND_API_KEY` enables password-reset email; optional `GROQ_API_KEY` enables AI-generated feedback insights. Feedback analysis remains available without the Groq key.

Manager and payment-counter JWTs are sent only as role-specific `HttpOnly`,
`SameSite=Strict` cookies; they are not returned in login JSON, saved in browser
storage, or placed in WebSocket URLs. Customer feedback access uses a separate
`HttpOnly` cookie and server-side session mapping; feedback access tokens are
not returned to page scripts or stored in browser storage. Existing feedback
references are migrated on their next successful refresh. The frontend build
also scans its public output for common credential formats. These protections
prevent page scripts from reading session cookies, but the person controlling
the browser can still inspect their own network traffic and cookies in developer
tools. Use HTTPS on untrusted networks because cookies sent over plain HTTP can
be intercepted.
When the frontend is hosted on a different origin, configure
`CORS_ALLOWED_ORIGINS` with its exact origin. The current strict-cookie setup
supports same-site deployments; a frontend hosted on a different site requires
an explicit HTTPS and CSRF design change rather than simply enabling CORS.

The frontend reads from `frontend/.env`. `VITE_API_BASE` is optional: local
development uses the Vite proxy, while production always uses the same origin
as the backend. Set `VITE_API_BASE` only when development needs a separate,
non-loopback backend.

---

## Deployment on a Windows PC or laptop

Install Node.js 20.9 or newer and create a machine-specific backend `.env` file. Use
the Manager or Employee desktop shortcut for a no-console launch; customers enter by
scanning their table's QR code. The manager batch launcher is also available at
[`START_DRAGONFLY_GARDEN.bat`](./Start%20the%20app%20in%20deployment%20form/Pc/START_DRAGONFLY_GARDEN.bat).
The desktop shortcuts start the backend without a visible command window and open
the selected role in a browser. Each launcher checks the readiness endpoint and
reuses a healthy server. If
the server is not running, it installs missing dependencies, builds the frontend,
starts the backend in the background, and waits for `/ready` before opening the
selected app screen. A local startup page opens first and shows progress while
installation, the frontend build, and server readiness are in progress. It then
opens the selected role automatically. If the server is already ready, the app
opens directly. Startup failures are shown in the page with a log location. In
production the backend serves the frontend on port 5000; there is no
separate frontend server on port 3000. The launchers work from the repository's
current folder and do not depend on a fixed `C:\` path.

While the app is open, every role checks the server connection and shows a
reconnecting or unavailable notice if service is interrupted. Live-update
reconnection is reported separately from the server being unavailable. Keep the
page open during an outage; do not refresh it or repeat an order or payment
until the connection returns and you have confirmed whether the first attempt
succeeded.

To create Manager and Employee desktop icons, double-click
[`CREATE_APP_SHORTCUTS.bat`](./CREATE_APP_SHORTCUTS.bat) in the repository root.
It runs `Create-App-Shortcuts.ps1`, uses the icons in `ICONS\ICO`, and creates
shortcuts that launch the hidden PowerShell startup script directly. After cloning
the repository on another PC,
double-click the batch file there to create shortcuts with paths and icons for
that PC.

The server listens on all network interfaces. For other devices to connect,
allow inbound TCP port 5000 through Windows Firewall and use the PC's LAN
address. The production frontend and its API/WebSocket connections use the
same host, so clients do not accidentally connect to their own `localhost`.
For a restaurant, a dedicated Wi-Fi router/access point is the most reliable
way to provide customer coverage.
For a manually configured hotspot, set `CAPTIVE_PORTAL_TARGET` in the backend
`.env` to that adapter's address (for example `http://192.168.137.1:5000/`);
leave it unset to use the detected LAN address. Open the manager UI through
that same address when generating customer QR codes.

Closing a browser only closes that browser window; the backend continues running
for other staff and customer devices. To stop the backend for everyone, sign in
as manager and use **Settings → Server control → Stop backend for everyone**.
The server rejects new requests, stops scheduled jobs, closes WebSocket sessions,
waits for active background jobs and in-flight HTTP requests, closes SQLite, and
then exits. To use the app again, open any role shortcut; it starts a new backend
if one is not already healthy. Startup and server output are saved under
`restaurant-system\backend\logs`.

The app does not enable a Wi-Fi hotspot automatically. Configure Windows Mobile Hotspot or
macOS Internet Sharing in the operating system, or use a Wi-Fi router. Hotspot support,
hardware, permissions, and network-sharing rules vary. A captive-portal prompt is controlled
by each customer device and is not guaranteed; table QR codes should point directly to the
server's LAN address.

Printer discovery runs when the manager opens Printer Management and refreshes
every 60 seconds while that section remains open. Selecting a default printer
also makes it the active printer for new print jobs. The printer must still be
installed or paired by the operating system and supported by its driver/print
queue. Bluetooth discovery can find printer devices exposed by the OS (usually
paired devices); the app cannot silently pair every nearby Bluetooth printer.
USB access and raw thermal printing likewise depend on OS drivers, permissions,
and printer support.

The production frontend build targets current Chrome/Edge (105+), Firefox
(121+), and Safari (15.4+). Browser vendors, OS versions, and device-specific
features can still affect rendering; this does not guarantee support for every
historical browser version.

## Deployment on macOS

Follow [02-MACOS_SETUP_GUIDE.md](./Documentations/02-MACOS_SETUP_GUIDE.md) for installing
dependencies, building the frontend, configuring the backend, and starting the app.
macOS printer discovery and printing use the installed macOS/CUPS printer queues.
