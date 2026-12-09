import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Index from "@/pages/Index";
import { useServerConnectionNotice } from "@/lib/useServerConnectionNotice";

vi.mock("@/components/garden/GardenAtmosphere", () => ({
  GardenAtmosphere: () => null,
}));
vi.mock("@/components/garden/LandingView", () => ({
  LandingView: () => <div data-testid="landing-view" />,
}));
vi.mock("@/components/garden/CustomerView", () => ({
  CustomerView: ({ qrCode, notify }: {
    qrCode: string;
    notify: (kind: "success" | "error", text: string) => void;
  }) => (
    <div data-testid="customer-view" data-qr-code={qrCode}>
      <button
        type="button"
        onClick={() => notify("error", "A long notification that should wrap inside the viewport instead of overflowing.")}
      >
        Trigger long toast
      </button>
    </div>
  ),
}));
vi.mock("@/components/garden/PaymentCounterView", () => ({
  PaymentCounterView: () => <div data-testid="payment-view" />,
}));
vi.mock("@/components/garden/ManagementView", () => ({
  ManagementView: () => <div data-testid="manager-view" />,
}));
vi.mock("@/components/ServerConnectionNotice", () => ({
  ServerConnectionNotice: ({ kind }: { kind: string | null }) => (
    <div data-testid="outage-screen" data-kind={kind} />
  ),
}));
vi.mock("@/lib/useServerConnectionNotice", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/useServerConnectionNotice")>();
  return { ...actual, useServerConnectionNotice: vi.fn() };
});

const outageViews = [
  { query: `?table=5&qr=table-${"a".repeat(64)}`, view: "customer-view" },
  { query: "?view=payment", view: "payment-view" },
  { query: "?view=manager", view: "manager-view" },
];

describe("Index server outage coverage", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
    vi.clearAllMocks();
  });

  it.each(outageViews)(
    "shows only the outage screen for $view when the server is down",
    ({ query, view }) => {
      window.history.replaceState({}, "", `/${query}`);
      vi.mocked(useServerConnectionNotice).mockReturnValue("offline");

      render(<Index />);

      expect(screen.getByTestId("outage-screen")).toHaveAttribute("data-kind", "offline");
      expect(screen.queryByTestId(view)).not.toBeInTheDocument();
    },
  );
});

describe("Index customer QR routing", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
    vi.clearAllMocks();
  });

  it("uses a valid QR credential when the URL also contains a customer view and table ID", async () => {
    const qrCode = `table-${"a".repeat(64)}`;
    window.history.replaceState({}, "", `/?view=customer&table=5&qr=${qrCode}`);
    vi.mocked(useServerConnectionNotice).mockReturnValue(null);

    render(<Index />);

    expect(await screen.findByTestId("customer-view")).toHaveAttribute("data-qr-code", qrCode);
  });

  it("keeps long notifications within the viewport and animates without shifting their alignment", async () => {
    const qrCode = `table-${"a".repeat(64)}`;
    window.history.replaceState({}, "", `/?view=customer&table=5&qr=${qrCode}`);
    vi.mocked(useServerConnectionNotice).mockReturnValue(null);

    render(<Index />);
    fireEvent.click(await screen.findByRole("button", { name: "Trigger long toast" }));

    const toast = screen.getByRole("status");
    const message = screen.getByText(
      "A long notification that should wrap inside the viewport instead of overflowing.",
    );

    expect(toast).toHaveClass("fixed", "inset-x-4", "flex", "justify-center");
    expect(toast.firstElementChild).toHaveClass("w-full", "max-w-lg", "animate-slide-down");
    expect(message).toHaveClass("min-w-0", "flex-1", "whitespace-normal", "break-words");
  });
});

describe("Index manager routing after server recovery", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
    vi.clearAllMocks();
  });

  it("renders the manager dashboard from the manager URL after recovery", async () => {
    window.history.replaceState({}, "", "/?view=manager");
    vi.mocked(useServerConnectionNotice).mockReturnValue("restored");

    render(<Index />);

    expect(await screen.findByTestId("manager-view")).toBeInTheDocument();
  });
});

describe("Index rejects retired shortcut URLs", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
    vi.clearAllMocks();
  });

  it.each(["?qr=table-1", "?qr=manager-1", "?qr=payment-counter-1"])(
    "does not enter a role from the obsolete URL %s",
    async (query) => {
      window.history.replaceState({}, "", `/${query}`);
      vi.mocked(useServerConnectionNotice).mockReturnValue(null);

      render(<Index />);

      expect(await screen.findByTestId("landing-view")).toBeInTheDocument();
      expect(screen.queryByTestId("customer-view")).not.toBeInTheDocument();
      expect(screen.queryByTestId("payment-view")).not.toBeInTheDocument();
      expect(screen.queryByTestId("manager-view")).not.toBeInTheDocument();
    },
  );
});
