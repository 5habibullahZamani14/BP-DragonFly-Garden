import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import ManagerPasswordReset from "@/pages/ManagerPasswordReset";
import { resetManagerPassword } from "@/lib/api";

vi.mock("@/lib/api", () => ({
  resetManagerPassword: vi.fn(),
}));

const renderResetPage = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <ManagerPasswordReset />
    </MemoryRouter>,
  );

describe("ManagerPasswordReset", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("submits the token and matching new password", async () => {
    vi.mocked(resetManagerPassword).mockResolvedValue({
      success: true,
      message: "Password reset successfully",
    });
    renderResetPage("/manager-reset?token=valid-reset-token");

    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-123" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "new-password-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));

    await waitFor(() => {
      expect(resetManagerPassword).toHaveBeenCalledWith("valid-reset-token", "new-password-123");
    });
    expect(await screen.findByRole("status")).toHaveTextContent("You can now sign in with your new password.");
  });

  it("does not submit when the passwords do not match", async () => {
    renderResetPage("/manager-reset?token=valid-reset-token");

    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-123" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "different-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The passwords do not match.");
    expect(resetManagerPassword).not.toHaveBeenCalled();
  });

  it("shows an invalid-link message when the token is missing", () => {
    renderResetPage("/manager-reset");

    expect(screen.getByRole("alert")).toHaveTextContent("This password reset link is invalid or expired.");
    expect(screen.getByRole("link", { name: "Return to manager login" })).toHaveAttribute("href", "/?view=manager");
  });
});
