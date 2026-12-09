import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedbackTab } from "@/components/garden/management/FeedbackTab";
import type { CustomerFeedback } from "@/lib/api";
import "@/i18n";

const apiMocks = vi.hoisted(() => ({
  fetchManagerFeedback: vi.fn(),
  fetchLatestFeedbackAnalysis: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    fetchManagerFeedback: apiMocks.fetchManagerFeedback,
    fetchLatestFeedbackAnalysis: apiMocks.fetchLatestFeedbackAnalysis,
  };
});

vi.mock("@/lib/useWebSocket", () => ({
  useWebSocket: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("manager feedback details", () => {
  it("shows who and when without an empty table placeholder", async () => {
    const feedback: CustomerFeedback = {
      id: 21,
      table_id: null,
      table_number: null,
      order_id: null,
      sender_name: "Shift lead",
      sender_email: null,
      comment: "The order queue was confusing.",
      ratings: {},
      rating_staff: null,
      rating_app: 4,
      rating_cleanliness: null,
      rating_food: null,
      rating_atmosphere: null,
      rating_value: null,
      suggestion_tags: [],
      status: "active",
      manager_response: null,
      responded_at: null,
      created_at: "2026-12-09T12:00:00.000Z",
      archived_at: null,
      images: [],
    };
    apiMocks.fetchManagerFeedback.mockResolvedValue([feedback]);
    apiMocks.fetchLatestFeedbackAnalysis.mockResolvedValue({});

    render(<FeedbackTab notify={vi.fn()} />);

    const feedbackButton = await screen.findByRole("button", { name: /The order queue was confusing/ });
    expect(feedbackButton).toHaveTextContent("Shift lead");
    expect(feedbackButton).toHaveTextContent("Submitted");

    fireEvent.click(feedbackButton);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Submitted by/)).toBeInTheDocument();
    expect(within(dialog).queryByText("Table")).not.toBeInTheDocument();
    await waitFor(() => expect(apiMocks.fetchManagerFeedback).toHaveBeenCalled());
  });
});
