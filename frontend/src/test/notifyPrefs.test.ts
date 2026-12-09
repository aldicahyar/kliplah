import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTIFY_PREF_KEY,
  canNotify,
  readNotifyEnabled,
  writeNotifyEnabled,
} from "../lib/notifyPrefs";

describe("notifyPrefs", () => {
  const originalNotification = globalThis.Notification;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalNotification === undefined) {
      delete (globalThis as { Notification?: unknown }).Notification;
    } else {
      Object.defineProperty(globalThis, "Notification", {
        value: originalNotification,
        configurable: true,
        writable: true,
      });
    }
  });

  it("defaults to false and persists true/false in localStorage", () => {
    expect(NOTIFY_PREF_KEY).toBe("kliplah.notify.enabled");
    expect(readNotifyEnabled()).toBe(false);
    writeNotifyEnabled(true);
    expect(window.localStorage.getItem(NOTIFY_PREF_KEY)).toBe("1");
    expect(readNotifyEnabled()).toBe(true);
    writeNotifyEnabled(false);
    expect(readNotifyEnabled()).toBe(false);
  });

  it("returns false when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readNotifyEnabled()).toBe(false);
  });

  it("canNotify reflects global Notification availability", () => {
    Object.defineProperty(globalThis, "Notification", {
      value: function MockNotification() {},
      configurable: true,
      writable: true,
    });
    expect(canNotify()).toBe(true);

    delete (globalThis as { Notification?: unknown }).Notification;
    expect(canNotify()).toBe(false);
  });
});
