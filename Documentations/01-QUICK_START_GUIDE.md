# 01 - QUICK START

This is a checklist, not a five-minute installation. It assumes the Windows PC or Mac
has already been installed, configured, and tested. For a new installation, use
[02-MACOS_SETUP_GUIDE.md](02-MACOS_SETUP_GUIDE.md) or
[03-LAPTOP_SETUP_GUIDE.md](03-LAPTOP_SETUP_GUIDE.md).

## What you need

- A configured Windows PC or Mac with the project installed.
- Node.js 20.9 or newer.
- A valid machine-specific backend `.env` containing a non-placeholder `JWT_SECRET`.
- A receipt printer installed and tested by the operating system.
- Manager login credentials. Do not put credentials in this document.

The actual printer model, paper width, cutter capability, Wi-Fi name/password, server
address, and manager credentials must be confirmed on the installed equipment. Do not
assume a model, width, or cutter based on an example in an old guide.

## Start and verify the configured system

1. Start the server:
   - Mac: open Terminal in the project folder and run `npm start` from
     `restaurant-system/backend`.
   - Windows PC: double-click the Manager or Employee desktop shortcut, or run
     [`START_DRAGONFLY_GARDEN.bat`](../Start%20the%20app%20in%20deployment%20form/Pc/START_DRAGONFLY_GARDEN.bat)
     for the manager view. The backend starts in the background; no command window
     needs to stay open.
2. From the server, check `http://127.0.0.1:5000/health`.
3. Connect a phone/computer to the same trusted network. Open the published app address
   in a browser; do not assume the device will open it automatically.
4. Sign in with the manager's credentials.
5. In **Management → Employees**, set a private six-digit PIN for each Cashier or
   payment-counter employee. Existing cashier records need a one-time PIN setup; their
   employee ID and name alone are no longer sufficient to sign in. Give each employee
   their PIN privately, and use the edit action to reset it if it is forgotten.
6. Test the payment-counter sign-in with an assigned employee ID and PIN. Do not put
   PINs in this guide, shared notes, or screenshots.
7. In **Settings → Printer Management**, select the installed printer and submit a test
   print. Confirm the paper physically prints and check cutter behavior separately.
8. Confirm the menu and existing data before accepting orders.
9. In **Management → Finance**, add recurring bills or one-time reminders for rent,
   electricity, water, gas, payroll, permits, or other planned costs. Set each next due date,
   recurrence, reminder lead time, and whether it is included in reminders and the month-end
   forecast. Turn off unused items; they are retained in a collapsed section.
10. When paying a tracked bill, use **Record payment** and enter the actual amount. This adds
    the expense to the ledger and advances the recurring due date. Do not separately enter
    the same payment as a manual expense. The manager notification bell shows upcoming enabled
    bills while signed in; reminders do not send email/SMS or run while the app is closed.
11. Review the Finance month-to-date and projected month-end figures. They are estimates, not
    audited net profit; recipe costs use current costs and salary plans are manual. Read the
    [README finance notes](../README.md#finance-expenses-and-report-history) before using the
    figures for accounting decisions.
12. To review report status changes or expense audit entries, open **Management → Logs**
    and choose **Reports** or **Finance**. These are audit events; the full daily report
    status remains in the application's report records.

## If something fails

- Mac setup: [02-MACOS_SETUP_GUIDE.md](02-MACOS_SETUP_GUIDE.md)
- Printer setup/troubleshooting: [04-PRINTER_TROUBLESHOOTING.md](04-PRINTER_TROUBLESHOOTING.md)
- Backups/recovery: [05-DISASTER_RECOVERY.md](05-DISASTER_RECOVERY.md)
- Updates: [06-UPDATE_GUIDE.md](06-UPDATE_GUIDE.md)

Employee PINs are six-digit convenience credentials, not substitutes for long passwords
where stronger credentials are appropriate. Keep each PIN private, never reuse or share it,
and ask a manager to reset it if it is forgotten or exposed.

The system can perform core local-network operations without internet after setup.
Optional email/cloud integrations and downloading updates require internet access. This
guide does not certify the physical printer, Wi-Fi coverage, or production readiness;
test those on site.
