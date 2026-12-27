/** The only file that knows about Cua Driver. Everything else sees `ComputerDriver`, which tests replace with a fake. */

import type * as CuaDriverModule from '@trycua/cua-driver';
import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CuaDriver } from '@trycua/cua-driver';

type CuaDriverLike = ReturnType<typeof CuaDriver.create>;

export interface AppInfo {
  pid: number;
  name: string;
  bundleId: string;
  running: boolean;
}

export interface WindowInfo {
  windowId: number;
  pid: number;
  appName: string;
  title: string;
  layer: number;
  onScreen: boolean;
  /** Higher is further in front. */
  z: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DriverResult {
  isError: boolean;
  errorCode?: string;
  /** How sure the driver is that an action took hold: 0 confirmed, 1 partial, 2 unverifiable, 3 probably nothing, 4 refused. */
  effect?: number;
  images: { mimeType: string; base64: string }[];
  // oxlint-disable-next-line id-denylist -- a property of DriverResult, read outside this file
  data: Record<string, unknown>;
}

export interface ComputerDriver {
  apps(): Promise<AppInfo[]>;
  windows(): Promise<WindowInfo[]>;
  call(name: string, args: Record<string, unknown>): Promise<DriverResult>;
}

/** The driver's own lists, as its JSON names them. */
interface RawApp {
  pid: number;
  name: string;
  bundle_id?: string;
  running?: boolean;
}
interface RawWindow {
  window_id: number;
  pid: number;
  app_name: string;
  title?: string;
  layer: number;
  is_on_screen?: boolean;
  z_index?: number;
  bounds?: { x: number; y: number; width: number; height: number };
}

export function cuaDriver(): ComputerDriver {
  let loading: Promise<CuaDriverLike> | undefined;
  const load = () =>
    (loading ??= (async () => {
      // Set before the library loads. A source read found no telemetry in the in-process SDK; this keeps it that way.
      process.env.DO_NOT_TRACK = '1';
      process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED = '0';
      // After each action the driver watches for a new window, about 100 ms. The tools look for one themselves, once the window has settled.
      process.env.CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS = '0';
      // Load from app.asar.unpacked so the SDK resolves libcua_driver_sdk.dylib outside the archive; dlopen() fails with ENOTDIR inside asar.
      const resolved = fileURLToPath(import.meta.resolve('@trycua/cua-driver'));
      const unpacked = resolved.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
      const sdk: typeof CuaDriverModule =
        unpacked !== resolved && existsSync(unpacked) ? await import(pathToFileURL(unpacked).href) : await import('@trycua/cua-driver');

      // In-process: without `embedded`, macOS would prefer a separately installed CuaDriver.app.
      return sdk.CuaDriver.create({ claudeCodeCompatibility: false, embedded: true });
    })());

  const call = async (name: string, args: Record<string, unknown>): Promise<DriverResult> => {
    const driver = await load();
    const result = await driver.callTool(name, JSON.stringify(args));

    return {
      isError: result.isError,
      errorCode: result.errorCode,
      effect: result.action?.effect,
      images: result.images.map((i: { mimeType: string; dataBase64: string }) => ({ mimeType: i.mimeType, base64: i.dataBase64 })),
      // oxlint-disable-next-line id-denylist -- a property of DriverResult
      data: result.structuredJson ? JSON.parse(result.structuredJson) : {}
    };
  };

  const read = async (name: string) => {
    const result = await call(name, {});
    if (result.isError) {
      throw new Error(`The computer could not be read (${result.errorCode ?? 'unknown error'}).`);
    }

    return result.data;
  };

  return {
    call,
    apps: async () => {
      const listed = await read('list_apps');

      return ((listed.apps ?? []) as RawApp[]).map((app: RawApp) => ({
        pid: app.pid,
        name: app.name,
        bundleId: app.bundle_id ?? '',
        running: !!app.running
      }));
    },
    windows: async () => {
      const listed = await read('list_windows');

      return ((listed.windows ?? []) as RawWindow[]).map((window: RawWindow) => ({
        windowId: window.window_id,
        pid: window.pid,
        appName: window.app_name,
        title: window.title ?? '',
        layer: window.layer,
        onScreen: !!window.is_on_screen,
        z: window.z_index ?? 0,
        x: window.bounds?.x ?? 0,
        y: window.bounds?.y ?? 0,
        width: window.bounds?.width ?? 0,
        height: window.bounds?.height ?? 0
      }));
    }
  };
}
