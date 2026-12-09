import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManagementView } from "@/components/garden/ManagementView";

const apiMocks = vi.hoisted(() => ({
  getManagerSession: vi.fn(),
  logoutManager: vi.fn(),
  checkSystemVersion: vi.fn(),
  fetchInventory: vi.fn(),
  fetchFinanceObligationReminders: vi.fn(),
  requestSystemShutdown: vi.fn(),
  requestSystemRestart: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/api", () => ({
  managerAuth: vi.fn(),
  logoutManager: apiMocks.logoutManager,
  getManagerSession: apiMocks.getManagerSession,
  sendPasswordResetEmail: vi.fn(),
  fetchInventory: apiMocks.fetchInventory,
  fetchFinanceObligationReminders: apiMocks.fetchFinanceObligationReminders,
  checkSystemVersion: apiMocks.checkSystemVersion,
  requestSystemShutdown: apiMocks.requestSystemShutdown,
  requestSystemRestart: apiMocks.requestSystemRestart,
}));

vi.mock("@/lib/useWebSocket", () => ({
  useWebSocket: vi.fn(),
}));

vi.mock("@/components/garden/HelpModal", () => ({
  HelpModal: () => null,
  createHelpSection: (t: (key: string) => string, id: string, key: string) => ({
    id,
    title: t(`${key}.title`),
    content: t(`${key}.body`),
  }),
}));

vi.mock("@/components/garden/SettingsModal", () => ({
  SettingsModal: () => null,
}));

const fetchResponse = {
  ok: true,
  status: 200,
  json: async () => ({ success: true, reports: [], jobs: [], issues: [] }),
};

describe("ManagementView server controls", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    apiMocks.getManagerSession.mockResolvedValue({
      success: true,
      id: "manager-test",
      name: "Test Manager",
    });
    apiMocks.checkSystemVersion.mockResolvedValue({ version: "test" });
    apiMocks.logoutManager.mockResolvedValue({ success: true });
    apiMocks.fetchInventory.mockResolvedValue([]);
    apiMocks.fetchFinanceObligationReminders.mockResolvedValue({ today: "2026-12-09", obligations: [] });
    apiMocks.requestSystemShutdown.mockResolvedValue({ success: true });
    apiMocks.requestSystemRestart.mockResolvedValue({ success: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(fetchResponse));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  const renderManager = async () => {
    render(<ManagementView qrCode="" notify={vi.fn()} />);
    return screen.findByRole("button", { name: "m.settings.serverControl" });
  };

  it("uses one compact launcher for the stacked stop and restart cards", async () => {
    const launcher = await renderManager();

    expect(launcher).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("button", { name: "m.settings.restartEveryone" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "m.settings.shutdownEveryone" })).not.toBeInTheDocument();

    fireEvent.click(launcher);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("m.settings.serverControlDialogDescription");
    expect(dialog).toHaveTextContent("m.settings.shutdownDescription");
    expect(dialog).toHaveTextContent("m.settings.restartDescription");
    expect(within(dialog).queryByText("STOP")).not.toBeInTheDocument();
    expect(within(dialog).getAllByText("m.settings.restartAction")).toHaveLength(1);

    const actionCards = dialog.querySelectorAll("button");
    expect(actionCards[0]).toHaveTextContent("m.settings.shutdownEveryone");
    expect(actionCards[1]).toHaveTextContent("m.settings.restartAction");
  });

  it.each([
    ["m.settings.shutdownEveryone", apiMocks.requestSystemShutdown],
    ["m.settings.restartAction", apiMocks.requestSystemRestart],
  ])("invokes the %s action card directly", async (actionLabel, request) => {
    const launcher = await renderManager();
    fireEvent.click(launcher);

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: new RegExp(actionLabel) }));

    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("adds upcoming finance obligations to the manager notification tray", async () => {
    apiMocks.fetchFinanceObligationReminders.mockResolvedValue({
      today: "2026-12-09",
      obligations: [{
        id: 8,
        name: "Water bill",
        amount_cents: 3200,
        due_date: "2026-12-12",
        reminder_days_before: 5,
      }],
    });
    await renderManager();

    fireEvent.click(screen.getByTitle("manager.notifications"));
    expect(await screen.findByText("manager.financeObligation.title")).toBeInTheDocument();
    expect(screen.getByText("manager.financeObligation.message")).toBeInTheDocument();
  });

  it("requires confirmation before logging out the manager", async () => {
    await renderManager();
    fireEvent.click(screen.getByRole("button", { name: "manager.logout" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("manager.logoutConfirmDescription");
    expect(apiMocks.logoutManager).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "manager.logout" }));
    await waitFor(() => expect(apiMocks.logoutManager).toHaveBeenCalledOnce());
  });

  it("switches management tabs without smooth-scroll motion and fades content in", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    sessionStorage.setItem("mgr_active_tab", "finance");
    await renderManager();

    const employeesTab = screen.getByRole("button", { name: "manager.employees" });
    fireEvent.click(employeesTab);

    expect(employeesTab).toHaveAttribute("aria-current", "page");
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(document.querySelector(".animate-in.fade-in.duration-150")).toBeInTheDocument();

    scrollTo.mockRestore();
  });
});
