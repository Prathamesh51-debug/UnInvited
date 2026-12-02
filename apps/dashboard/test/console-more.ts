import { fireEvent, screen } from '@testing-library/react';

/** Opens the More disclosure when it is collapsed, then clicks the named tab inside it. */
export async function openMoreTab(name: string): Promise<void> {
  const more = await screen.findByRole('button', { name: 'More' });
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  fireEvent.click(await screen.findByRole('button', { name }));
}

