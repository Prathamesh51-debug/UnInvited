import { fireEvent, screen } from '@testing-library/react';

/** Opens the More disclosure when it is collapsed, then clicks the named tab inside it. */
export async function openMoreTab(name: string): Promise<void> {
  const picker = screen.queryByRole('combobox', { name: 'More workspace views' });
  if (picker) {
    const option = await screen.findByRole<HTMLOptionElement>('option', { name });
    fireEvent.change(picker, { target: { value: option.value } });
    return;
  }
  const more = await screen.findByRole('button', { name: 'More' });
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  fireEvent.click(await screen.findByRole('button', { name }));
}

