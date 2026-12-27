import { Notification } from 'electron';
import { mainWindow } from '@mempengy/core/window';

/** A notification, when the user is elsewhere and the system can show one. */
export function notifyWhenAway(title: () => string, body: string) {
  const win = mainWindow();
  if (win && !win.isFocused() && Notification.isSupported()) {
    new Notification({ title: title(), body }).show();
  }
}
