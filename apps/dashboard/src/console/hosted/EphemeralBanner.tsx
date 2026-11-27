/** Plain warning that hosted data does not survive a restart or deploy. Shown only when ephemeral. */
export function EphemeralBanner({ ephemeral }: { ephemeral: boolean }) {
  if (!ephemeral) return null;
  return (
    <section className="warning" aria-label="Temporary storage" data-testid="ephemeral-banner">
      This service keeps workspaces in temporary storage. Everything here, including your servers, approvals, and
      invitations, is lost when the service restarts or is deployed again. Save your workspace key, and expect to set
      things up again after a restart.
    </section>
  );
}
