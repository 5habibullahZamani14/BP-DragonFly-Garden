# 02 - macOS SETUP

This guide prepares a Mac to run the restaurant system. Only one server should accept
orders at a time; do not run a second live database as a standby without planning a
controlled data restore.

## Requirements

For general Mac and toolchain preparation, see
[02.1-MACOS_HOST_PREPARATION.md](02.1-MACOS_HOST_PREPARATION.md).

- macOS on an Intel or Apple silicon Mac.
- Node.js 20.9 or newer. Install the current macOS LTS package from
  [nodejs.org](https://nodejs.org/); use a Node version matching the Mac's architecture.
- Git. Xcode Command Line Tools provide Git; install them with `xcode-select --install`
  if Git is unavailable.
- A printer installed and tested in **System Settings → Printers & Scanners**, if printing
  is required.

Verify setup in Terminal:

```bash
node --version
npm --version
git --version
```

## Install and configure

Clone the repository or update an existing clean checkout. Do not copy `node_modules`,
another computer's `.env`, or a live SQLite database.

```bash
git clone https://github.com/5habibullahZamani14/BP-DragonFly-Garden.git
cd BP-DragonFly-Garden/restaurant-system/backend
npm ci
cd ../../frontend
npm ci
npm run build
```

Create a machine-specific backend configuration:

```bash
cd ../restaurant-system/backend
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Add the generated value as `JWT_SECRET` in `restaurant-system/backend/.env`. Keep this
file private; leave optional integration keys unset unless configured. `.env.local`, when
present, overrides `.env`.

## Start the application

In Terminal, from the project root:

```bash
cd restaurant-system/backend
npm start
```

Keep the Terminal window open while the server is in use. Open `http://localhost:5000` on
the Mac. Other devices on the trusted local network should use the Mac's current LAN
address, which can be found in **System Settings → Network**. The app detects its host
address for table QR codes; configure `CAPTIVE_PORTAL_TARGET` only if the detected address
is not reachable by customer devices.

To run in development mode, start the backend with `npm run dev`, then in a second
Terminal window run:

```bash
cd frontend
npm run dev
```

Open the URL printed by Vite.

## Network and backup

Use a Wi-Fi router/access point for the restaurant network when possible. macOS Internet
Sharing can be configured in **System Settings → General → Sharing**, but availability and
network behavior depend on the Mac and its network adapters. The app cannot configure it
automatically, and customer devices are not guaranteed to open a captive-portal prompt.

Before maintenance, stop the backend with `Ctrl+C` in its Terminal window. Follow
[05.1-BACKUP_PROCEDURES.md](05.1-BACKUP_PROCEDURES.md) to create and verify a manual or
manager-dashboard backup.

macOS has not been exercised on this Windows development machine. Test application
startup, network access, printer output, and backup/restore on the target Mac before
accepting restaurant orders.
