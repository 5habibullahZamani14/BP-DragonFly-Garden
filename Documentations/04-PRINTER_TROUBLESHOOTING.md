# 04 - PRINTER TROUBLESHOOTING

The system submits Windows print jobs to the selected Windows printer queue. On macOS,
printing uses the configured system/CUPS printer path. A message that a job was accepted
by the operating system is not proof that paper printed successfully.

## Windows laptop

### Printer is missing from Printer Management

1. Confirm the printer is powered on and listed under Windows **Settings → Bluetooth &
   devices → Printers & scanners**.
2. Print a Windows test page.
3. Restart the backend after installing or changing the printer driver.
4. In **Settings → Printer Management**, discover printers again and select the exact
   Windows queue name.

Windows printer sharing and `print_gdi.exe` are not required for the application's
Windows print-queue path.

### Print job is accepted but no paper comes out

- Check the Windows queue for paused, offline, or failed jobs.
- Check the printer's power, paper, cable/network connection, and status indicators.
- Confirm the same queue can print a Windows test page.
- Check backend output for printer submission errors.

### A print job needs review

- The application did not receive confirmation that submission finished. The job might
  already be in the queue or printed.
- Inspect the operating-system queue and the physical printer before arranging a manual
  reprint. Do not mark the job reviewed until you have checked; marking it reviewed does
  not reprint it.
- The application will not automatically retry uncertain jobs, to avoid duplicate tickets.

### Width, margins, or cutting are wrong

- Check the manufacturer's driver settings and selected paper size.
- The app has no paper-width or margin controls and sends no cutter command. Windows,
  the driver, and the printer determine the printable edges and cutter behavior.
- Print a Windows test page, then submit an app test ticket and inspect the physical output.

## macOS

- Confirm the printer is installed in **System Settings → Printers & Scanners** and print
  a macOS test page.
- In **Settings → Printer Management**, refresh discovery and select the installed queue.
- Check the macOS print queue and backend logs for the specific failure.
- Confirm the selected queue/driver is compatible with the printer before relying on a
  thermal-print configuration.

## Before putting a printer into service

- Print a test ticket from the app.
- Confirm the text is readable and fits the paper.
- Verify physical output and, if applicable, the cutter.
- Repeat the test after changing the driver, printer queue, or printer settings.

For platform-specific setup, see
[03.2-PRINTER_SETUP.md](03.2-PRINTER_SETUP.md) (Windows) and
[02.2-MACOS_PRINTER_SETUP.md](02.2-MACOS_PRINTER_SETUP.md) (macOS).
