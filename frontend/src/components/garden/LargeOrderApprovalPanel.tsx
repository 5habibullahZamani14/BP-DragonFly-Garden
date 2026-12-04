import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  approveLargeOrderRequest,
  fetchLargeOrderApprovalRequests,
  rejectLargeOrderRequest,
  type LargeOrderApprovalRequest,
  type OrderApprovalShortage,
} from "@/lib/api";
import { safeConsoleError } from "@/lib/safeConsole";
import { useWebSocket } from "@/lib/useWebSocket";
import { useTranslation } from "react-i18next";

interface LargeOrderApprovalPanelProps {
  qrCode: string;
  notify: (kind: "success" | "error", text: string) => void;
}

const isShortageList = (value: unknown): value is OrderApprovalShortage[] =>
  Array.isArray(value) && value.every((item) =>
    typeof item === "object" &&
    item !== null &&
    "name" in item &&
    typeof item.name === "string" &&
    "requiredAmount" in item &&
    typeof item.requiredAmount === "number" &&
    "currentStock" in item &&
    typeof item.currentStock === "number" &&
    "shortfall" in item &&
    typeof item.shortfall === "number",
  );

export const LargeOrderApprovalPanel = ({
  qrCode,
  notify,
}: LargeOrderApprovalPanelProps) => {
  const { t } = useTranslation();
  const [requests, setRequests] = useState<LargeOrderApprovalRequest[]>([]);
  const [selectedRequest, setSelectedRequest] = useState<LargeOrderApprovalRequest | null>(null);
  const [confirmationText, setConfirmationText] = useState("");
  const [isResolving, setIsResolving] = useState(false);

  const loadRequests = useCallback(async () => {
    const pending = await fetchLargeOrderApprovalRequests(qrCode);
    setRequests(pending);
  }, [qrCode]);

  useEffect(() => {
    void loadRequests().catch((error) => {
      safeConsoleError("Failed to load large-order approval requests", error);
      notify("error", t("payment.largeOrderLoadFailed", "Could not load large-order requests."));
    });
  }, [loadRequests, notify, t]);

  const refreshIfAlreadyResolved = async (error: unknown) => {
    const body = error && typeof error === "object" && "body" in error
      ? (error as { body?: unknown }).body
      : null;
    const errorCode = body && typeof body === "object" && "code" in body
      ? (body as { code?: unknown }).code
      : null;
    if (errorCode !== "ORDER_APPROVAL_ALREADY_RESOLVED") return;

    try {
      await loadRequests();
    } catch (refreshError) {
      safeConsoleError("Failed to refresh large-order requests after concurrent resolution", refreshError);
      notify("error", t("payment.largeOrderLoadFailed", "Could not load large-order requests."));
    }
  };

  useWebSocket([
    "ORDER_APPROVAL_REQUEST",
    "ORDER_APPROVAL_RESOLVED",
    "NEW_ORDER",
    "CONNECTION_RESTORED",
    "DATA_REFRESH",
  ], (event) => {
    if (event.type === "ORDER_APPROVAL_RESOLVED") {
      const payload = event.payload as { id?: number; status?: string };
      if (payload?.id && payload.status) {
        setRequests((current) => current.filter((request) => request.id !== payload.id));
        setSelectedRequest((current) => current?.id === payload.id ? null : current);
      }
    }

    void loadRequests().catch((error) => {
      safeConsoleError("Failed to refresh large-order approval requests", error);
    });
  }, "payment_counter", true);

  const rejectRequest = async (request: LargeOrderApprovalRequest) => {
    if (isResolving) return;
    setIsResolving(true);
    try {
      await rejectLargeOrderRequest(qrCode, request.id);
      setRequests((current) => current.filter((item) => item.id !== request.id));
      setSelectedRequest((current) => current?.id === request.id ? null : current);
      notify("success", t("payment.largeOrderRejected", "Large order declined."));
    } catch (error) {
      await refreshIfAlreadyResolved(error);
      safeConsoleError("Failed to decline large-order request", error);
      notify("error", error instanceof Error ? error.message : t("payment.largeOrderResolveFailed", "Could not resolve this request."));
    } finally {
      setIsResolving(false);
    }
  };

  const approveRequest = async () => {
    if (!selectedRequest || isResolving || confirmationText !== selectedRequest.required_confirmation) return;
    setIsResolving(true);
    try {
      await approveLargeOrderRequest(qrCode, selectedRequest.id, confirmationText);
      setRequests((current) => current.filter((request) => request.id !== selectedRequest.id));
      setSelectedRequest(null);
      setConfirmationText("");
      notify("success", t("payment.largeOrderApproved", "Large order approved and sent to the kitchen."));
    } catch (error) {
      const body = error && typeof error === "object" && "body" in error
        ? (error as { body?: unknown }).body
        : null;
      const details = body && typeof body === "object" && "details" in body
        ? (body as { details?: unknown }).details
        : null;
      const detailObject = details && typeof details === "object"
        ? details as { shortages?: unknown; requiredConfirmation?: unknown }
        : null;
      if (
        detailObject &&
        typeof detailObject.requiredConfirmation === "string" &&
        isShortageList(detailObject.shortages)
      ) {
        setSelectedRequest((current) => current ? {
          ...current,
          shortages: detailObject.shortages,
          required_confirmation: detailObject.requiredConfirmation as string,
        } : current);
        setConfirmationText("");
        notify("error", t("payment.largeOrderStockChanged", "Stock changed. Review the updated shortage and confirm again."));
      } else {
        await refreshIfAlreadyResolved(error);
        safeConsoleError("Failed to approve large-order request", error);
        notify("error", error instanceof Error ? error.message : t("payment.largeOrderResolveFailed", "Could not resolve this request."));
      }
    } finally {
      setIsResolving(false);
    }
  };

  if (requests.length === 0) return null;

  return (
    <>
      <section aria-labelledby="large-order-approval-title" className="mb-8 space-y-3">
        <div className="flex items-center gap-2">
          <h2 id="large-order-approval-title" className="font-1 text-2xl font-semibold text-foreground">
            {t("payment.largeOrderApprovals", "Exceptional order requests")}
          </h2>
          <Badge variant="destructive">{requests.length}</Badge>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {requests.map((request) => (
            <Card key={request.id} className="border-amber-400/70 shadow-md">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center justify-between gap-3 text-lg">
                  <span>{t("payment.table", "Table")} {request.table_number}</span>
                  <Badge variant={request.shortages.length ? "destructive" : "secondary"}>
                    {request.shortages.length
                      ? t("payment.stockShortage", "Stock shortage")
                      : t("payment.stockAvailable", "Stock available")}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <ul className="space-y-1 text-sm">
                  {request.items.map((item, index) => (
                    <li key={`${item.menu_item_id}-${index}`} className="flex justify-between gap-3">
                      <span>{item.quantity} × {item.item_name}</span>
                    </li>
                  ))}
                </ul>
                {request.shortages.length > 0 && (
                  <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                    <p className="mb-1 flex items-center gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {t("payment.missingIngredients", "Ingredients currently insufficient")}
                    </p>
                    {request.shortages.map((shortage) => (
                      <p key={shortage.inventoryItemId}>
                        {shortage.name}: {shortage.requiredAmount.toLocaleString()} {shortage.unit || ""}
                        {" "}needed, {shortage.currentStock.toLocaleString()} available
                        {" "}({shortage.shortfall.toLocaleString()} short)
                      </p>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => { setSelectedRequest(request); setConfirmationText(""); }}>
                    {t("payment.reviewLargeOrder", "Review request")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={isResolving}
                    onClick={() => void rejectRequest(request)}
                  >
                    <X className="mr-1 h-4 w-4" />
                    {t("payment.declineLargeOrder", "Decline")}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <Dialog
        open={selectedRequest !== null}
        onOpenChange={(open) => {
          if (!open && !isResolving) {
            setSelectedRequest(null);
            setConfirmationText("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("payment.confirmLargeOrder", "Confirm exceptional order")}</DialogTitle>
            <DialogDescription>
              {t("payment.largeOrderConfirmDescription", "Review the requested quantities and type the exact confirmation phrase. This approval is recorded under your staff account.")}
            </DialogDescription>
          </DialogHeader>
          {selectedRequest && (
            <div className="space-y-4">
              <p className="font-semibold">
                {t("payment.table", "Table")} {selectedRequest.table_number}
                {" — "}
                {selectedRequest.items.map((item) => `${item.quantity} × ${item.item_name}`).join(", ")}
              </p>
              {selectedRequest.shortages.length > 0 && (
                <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                  <p className="mb-1 flex items-center gap-2 font-bold">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    {t("payment.stockOverrideWarning", "Approving will create this order despite the shortages and may make inventory negative. The override will be logged.")}
                  </p>
                  {selectedRequest.shortages.map((shortage) => (
                    <p key={shortage.inventoryItemId}>
                      {shortage.name}: {shortage.requiredAmount.toLocaleString()} {shortage.unit || ""}
                      {" "}needed, {shortage.currentStock.toLocaleString()} available
                      {" "}({shortage.shortfall.toLocaleString()} short)
                    </p>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <label htmlFor="large-order-confirmation" className="text-sm font-medium">
                  {t("payment.typeConfirmationPhrase", "Type this phrase exactly (pasting is disabled):")}
                  <span className="mt-1 block font-mono font-bold text-foreground">
                    {selectedRequest.required_confirmation}
                  </span>
                </label>
                <Input
                  id="large-order-confirmation"
                  autoComplete="off"
                  value={confirmationText}
                  onChange={(event) => setConfirmationText(event.target.value)}
                  onPaste={(event) => event.preventDefault()}
                  onDrop={(event) => event.preventDefault()}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={isResolving}
              onClick={() => { setSelectedRequest(null); setConfirmationText(""); }}
            >
              {t("common.cancel", "Cancel")}
            </Button>
            <Button
              disabled={
                isResolving ||
                !selectedRequest ||
                confirmationText !== selectedRequest.required_confirmation
              }
              onClick={() => void approveRequest()}
            >
              <Check className="mr-1 h-4 w-4" />
              {t("payment.approveLargeOrder", "Approve and send to kitchen")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
