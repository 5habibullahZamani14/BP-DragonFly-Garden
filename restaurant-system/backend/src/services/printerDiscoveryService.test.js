const assert = require("node:assert/strict");
const test = require("node:test");
const printerDiscoveryService = require("./printerDiscoveryService");

test("parses enabled CUPS queues and associates each device with the correct queue", () => {
  const printers = printerDiscoveryService.parseCUPSPrinters([
    "printer kitchen is idle. enabled since Tue 12 Mar 2024 10:00:00 AM",
    "printer receipt is printing. enabled since Tue 12 Mar 2024 10:01:00 AM",
    "printer manager receipt is idle. enabled since Tue 12 Mar 2024 10:02:00 AM",
    "printer old_queue disabled since Tue 12 Mar 2024 09:00:00 AM - reason",
    "device for kitchen: usb://vendor/kitchen",
    "device for receipt: ipp://192.0.2.10/print",
    "device for manager receipt: usb://vendor/manager"
  ].join("\n"));

  assert.deepEqual(printers.map(printer => [printer.name, printer.status, printer.port]), [
    ["kitchen", "idle", "usb://vendor/kitchen"],
    ["receipt", "printing", "ipp://192.0.2.10/print"],
    ["manager receipt", "idle", "usb://vendor/manager"]
  ]);
});

test("CUPS printer discovery metadata reflects macOS", () => {
  const [printer] = printerDiscoveryService.parseCUPSPrinters(
    "printer Cafe Receipt is idle. enabled since Tue 12 Mar 2024 10:00:00 AM\ndevice for Cafe Receipt: usb://vendor/receipt",
    "darwin"
  );

  assert.equal(printer.platform, "darwin");
  assert.equal(printer.connectionType, "wire");
});

test("macOS printer discovery uses installed CUPS queues", async () => {
  const originalDiscoverCUPSPrinters = printerDiscoveryService.discoverCUPSPrinters;
  let discoveredPlatform;
  printerDiscoveryService.clearCache();
  printerDiscoveryService.discoverCUPSPrinters = async (platform) => {
    discoveredPlatform = platform;
    return [];
  };

  try {
    await printerDiscoveryService.discoverPrinters("darwin");
    assert.equal(discoveredPlatform, "darwin");
  } finally {
    printerDiscoveryService.discoverCUPSPrinters = originalDiscoverCUPSPrinters;
    printerDiscoveryService.clearCache();
  }
});

test("Linux printer discovery is no longer supported", async () => {
  printerDiscoveryService.clearCache();
  try {
    await assert.rejects(
      printerDiscoveryService.discoverPrinters("linux"),
      /Printer discovery is not supported on linux/
    );
  } finally {
    printerDiscoveryService.clearCache();
  }
});
