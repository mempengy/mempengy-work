/** What the specs do in a window of the app, the same for the Website and the Desktop. */
import type { Page } from '@playwright/test';

/** What the app's preload (Desktop) or web transport puts on `window`. */
interface AppBridge {
  pengy?: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> };
}

function waitForApp(page: Page) {
  return page.waitForFunction(() => Boolean((window as unknown as AppBridge).pengy));
}

async function invoke(page: Page, channel: string, ...args: unknown[]) {
  await page.evaluate(([name, rest]) => (window as unknown as AppBridge).pengy!.invoke(name, ...rest), [channel, args] as const);
}

/**
 * Connects the stub as the host's model provider and skips onboarding. It goes through the app's own channels, not its
 * screens: this is setup, and the screens get scenarios of their own.
 */
export async function connectStubModel(page: Page, stubUrl: string) {
  await waitForApp(page);
  await invoke(page, 'providers:addCustom', 'Stub', stubUrl, 'stub-key');
  await skipOnboarding(page);
}

export async function skipOnboarding(page: Page) {
  await waitForApp(page);
  await invoke(page, 'settings:finishOnboarding');
  await page.reload();
  await waitForApp(page);
}

export function composer(page: Page) {
  return page.locator('main textarea').first();
}

export async function sendMessage(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

/** Reloads the window and opens the chat again, as a user coming back to it would. Every chat in a spec is named "Test chat". */
export async function reloadAndReopenChat(page: Page) {
  await page.reload();
  await page.getByRole('button', { name: 'Test chat' }).first().click();
}

export async function choosePermissionMode(page: Page, mode: 'Ask first' | 'Auto-approve edits' | 'Auto-approve everything') {
  await page.getByRole('button', { name: /^Permissions:/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${mode}`) }).click();
}

/** Opens a page of Settings from the sidebar's footer: a button on the Desktop, an item of the server's menu on the Website. */
export async function openSettings(page: Page, section: string) {
  const serverMenu = page.getByRole('button', { name: /Mempengy Server/ });
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
  await serverMenu.or(settingsButton).first().waitFor();
  // The Desktop's cloud switcher carries the server's name too, so look for the Desktop's button first.
  if (await settingsButton.isVisible()) {
    await settingsButton.click();
  } else {
    await serverMenu.click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
  }

  await page.getByRole('tab', { name: section }).click();
}

export async function closeSettings(page: Page) {
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'hidden' });
}

/** Turns an experimental feature on in Settings, as a user would. */
export async function enableExperimentalFeature(page: Page, feature: string) {
  await openSettings(page, 'Features');
  await page.getByRole('switch', { name: `Enable ${feature}` }).click();
  await closeSettings(page);
}
