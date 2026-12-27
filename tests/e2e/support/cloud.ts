/** Pairs the Desktop with a server the way a user does: Connect cloud, sign in in the browser, authorize. */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { closeSettings, openSettings, skipOnboarding } from './app-window';
import type { TestServer } from './server';

interface Pairing {
  desktop: ElectronApplication;
  page: Page;
  /** A browser already signed in to the server, standing in for the system browser. */
  serverPage: Page;
  server: TestServer;
}

interface Captured {
  openedUrls?: string[];
}

export async function connectDesktopToServer({ desktop, page, serverPage, server }: Pairing) {
  // Keep the URL instead of handing it to the operating system, which no test can drive.
  await desktop.evaluate(({ shell }) => {
    const captured = globalThis as unknown as Captured;
    captured.openedUrls = [];
    shell.openExternal = async (url: string) => {
      captured.openedUrls!.push(url);
    };
  });
  await skipOnboarding(page);

  await openSettings(page, 'Clouds');
  await page.getByRole('button', { name: 'Add a cloud' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect a cloud workspace' });
  const signIn = dialog.getByRole('button', { name: 'Sign in with browser' });
  // Text typed while the dialog is still opening is lost, so type until the button takes it.
  await expect(async () => {
    await dialog.getByRole('textbox').fill(server.url);
    await expect(signIn).toBeEnabled({ timeout: 500 });
  }).toPass();
  await signIn.click();

  const openedUrl = () => desktop.evaluate(() => (globalThis as unknown as Captured).openedUrls?.[0] ?? '');
  await expect.poll(openedUrl).toContain('desktopCallback');
  await serverPage.goto(await openedUrl());
  await serverPage.getByRole('button', { name: /Authorize/ }).click();
  await expect(dialog).toBeHidden();
  await closeSettings(page);

  // Everything the spec does next happens on the server.
  await page.getByRole('button', { name: 'My Computer Local workspace' }).click();
  await page.getByRole('option', { name: /Mempengy Server/ }).click();
  await page
    .getByRole('button', { name: /Mempengy Server/ })
    .first()
    .waitFor();
  await page.getByRole('button', { name: 'stub-model' }).waitFor();
}
