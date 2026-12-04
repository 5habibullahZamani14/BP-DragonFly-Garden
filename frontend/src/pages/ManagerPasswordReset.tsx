import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resetManagerPassword } from "@/lib/api";

const ManagerPasswordReset = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") || "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [complete, setComplete] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");

    if (!token) {
      setError("This password reset link is invalid or expired. Request a new one.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      await resetManagerPassword(token, password);
      setComplete(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to reset the password. Request a new link.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{complete ? "Password updated" : "Reset manager password"}</CardTitle>
          <CardDescription>
            {complete
              ? "Your manager password has been changed."
              : "Choose a new password for the manager account."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {complete ? (
            <p role="status" className="text-sm text-green-700">
              You can now sign in with your new password.
            </p>
          ) : !token ? (
            <p role="alert" className="text-sm text-red-600">
              This password reset link is invalid or expired. Request a new one.
            </p>
          ) : (
            <form id="manager-password-reset" onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm new password</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              </div>
              {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            </form>
          )}
        </CardContent>
        <CardFooter className="flex flex-col items-stretch gap-3">
          {complete || !token ? (
            <Button asChild>
              <Link to="/?view=manager">Return to manager login</Link>
            </Button>
          ) : (
            <Button type="submit" form="manager-password-reset" disabled={submitting}>
              {submitting ? "Updating password..." : "Update password"}
            </Button>
          )}
        </CardFooter>
      </Card>
    </main>
  );
};

export default ManagerPasswordReset;
