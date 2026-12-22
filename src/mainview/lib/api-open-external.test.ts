// `api.openExternal` asks the core to open the URL in the OS browser. A core
// with no native bridge (headless: the fork's Linux setup, where the UI runs in
// a browser tab) answers 501, and the webview then opens the tab itself.
//
// The cases below run IN ORDER on purpose: the module remembers the first 501
// for the rest of the page's life, so the bridge-present cases must come before
// it and every later case exercises the remembered path.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { api } from "./api.ts";

const realFetch = globalThis.fetch;
const realWindow = (globalThis as { window?: unknown }).window;
const BLOCKED = "The browser blocked the new tab. Allow pop-ups for this page and try again.";

/** Paths the fake core was asked for. */
let fetched: string[] = [];
/** Arguments of every `window.open` call. */
let opened: unknown[][] = [];
/** What `window.open` returns: a fake tab, or `null` for a blocked pop-up. */
let tab: { opener: unknown } | null;
let location: { href: string };

beforeEach(() => {
  fetched = [];
  opened = [];
  tab = { opener: {} };
  location = { href: "http://localhost:5173/" };
  (globalThis as { window?: unknown }).window = {
    location,
    open: (...args: unknown[]) => {
      opened.push(args);
      return tab;
    },
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { window?: unknown }).window = realWindow;
});

function coreAnswers(status: number, body: unknown) {
  globalThis.fetch = (async (input: unknown) => {
    fetched.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

describe("api.openExternal", () => {
  const url = "https://example.com/";

  test("with a native bridge the core opens it and the webview does not", async () => {
    coreAnswers(200, { opened: true, url });
    expect(await api.openExternal(url)).toEqual({ opened: true, url });
    expect(fetched).toHaveLength(1);
    expect(opened).toHaveLength(0);
  });

  test("a non-501 error propagates and opens nothing", async () => {
    coreAnswers(500, { error: "boom" });
    await expect(api.openExternal(url)).rejects.toThrow("boom");
    expect(opened).toHaveLength(0);
  });

  test("501 opens a tab with no opener", async () => {
    coreAnswers(501, { error: "not available in headless mode" });
    expect(await api.openExternal(url)).toEqual({ opened: true, url });
    expect(opened).toEqual([[url, "_blank"]]);
    expect(tab!.opener).toBeNull();
  });

  test("after a 501 the tab opens synchronously, without asking the core", async () => {
    coreAnswers(200, { opened: true, url });
    const pending = api.openExternal(url);
    // Before the await: still inside the click's user activation.
    expect(opened).toEqual([[url, "_blank"]]);
    await pending;
    expect(fetched).toHaveLength(0);
  });

  test("a blocked pop-up rejects with a message the user can act on", async () => {
    tab = null;
    await expect(api.openExternal(url)).rejects.toThrow(BLOCKED);
  });

  test("schemes other than http, https and mailto are refused", async () => {
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd"]) {
      await expect(api.openExternal(bad)).rejects.toThrow("unsupported url scheme");
    }
    expect(opened).toHaveLength(0);
    expect(location.href).toBe("http://localhost:5173/");
  });

  test("mailto hands off through location, leaving no blank tab", async () => {
    expect(await api.openExternal("mailto:a@b.c")).toEqual({ opened: true, url: "mailto:a@b.c" });
    expect(location.href).toBe("mailto:a@b.c");
    expect(opened).toHaveLength(0);
  });
});
