# 06 - UPDATE GUIDE

Update application code only during a maintenance window, after a verified backup. Keep
the production database and machine-specific `.env` separate from code updates.

## Choose a procedure

- [06.1-GITHUB_UPDATES.md](06.1-GITHUB_UPDATES.md): update from the Git repository.
- [06.2-MANUAL_UPDATES.md](06.2-MANUAL_UPDATES.md): update from a complete, trusted
  offline release.
- [06.3-VERSION_CHECK.md](06.3-VERSION_CHECK.md): compare local and remote code versions.

## Safe update option

The manager dashboard provides **Settings → System Updates** for eligible Git updates.
It fetches the configured `origin` branch (`UPDATE_BRANCH`, or `main` when unset), checks
that `origin` matches `UPDATE_REMOTE_URL` (the project repository by default), that the
installation is clean and can fast-forward, and that every incoming commit has a valid
GPG signature from a fingerprint explicitly listed in `UPDATE_TRUSTED_COMMIT_SIGNERS`
in the backend `.env`. If no trusted fingerprint is configured, automatic updates are
disabled. Before installation, it blocks new writes, waits for current writes to finish,
refuses active/unpaid orders, and creates an encrypted backup which it decrypts and
inspects to verify integrity. The candidate is staged in a temporary Git worktree;
backend tests, frontend tests, and the frontend production build must all pass before
the update is applied.

The updater refuses dirty or diverged installations and updates that change backend
dependency manifests, project `.npmrc` files, or `.env` files. It runs staging commands
without inheriting the backend's runtime environment variables, but it is not an operating
system sandbox: signed build/test code still runs with the application account's filesystem
and network permissions. Trust only signing keys controlled by the project maintainer.
Writes remain blocked until the backend is restarted. An interrupted frontend publish is
reconciled on startup from a Git-directory recovery record. Preserve local changes and use
the controlled procedure in [06.1-GITHUB_UPDATES.md](06.1-GITHUB_UPDATES.md) for blocked
cases.

The updater itself does not migrate or restore the database. The new backend performs its
normal schema initialization on startup, and the updater trials migrations against a
disposable copy of the live database before installation. This cannot guarantee production
startup or reverse a schema change; a release with schema changes still needs a separately
reviewed migration and rollback plan.

Only update during a maintenance window, after a verified backup. After restarting,
verify the health endpoint, manager login, saved data, and physical printer output. A
successful build alone does not prove that the restaurant is ready for service.
