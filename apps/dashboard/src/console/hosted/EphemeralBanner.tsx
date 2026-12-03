/** Plain warning that hosted data does not survive a restart or deploy. Shown only when ephemeral. */
export function EphemeralBanner({ ephemeral }: { ephemeral: boolean }) {
  if (!ephemeral) return null;
  return (
    <section className="workspace-storage" aria-label="Temporary storage" data-testid="ephemeral-banner">
      <strong>Temporary workspace.</strong> Your setup is lost when the service restarts or is deployed again.
    </section>
  );
}
