/**
 * Copyright 2026 Circle Internet Group, Inc.  All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authCookieName, browserSupabaseUrl } from "@/lib/supabase/browser-url";
import { createClient as createAppClient } from "@/lib/supabase/client";
import nextConfig from "@/next.config";
import { config as proxyConfig } from "@/proxy";

const LOCAL = "http://127.0.0.1:54321";
const HOSTED = "https://abc.supabase.co";
const PREVIEW = "https://xyz.preview.studio.arc.io";

const createBrowserClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({ createBrowserClient, createServerClient: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("browserSupabaseUrl", () => {
  it.each(["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"])(
    "calls a local Supabase directly from %s",
    (page) => {
      expect(browserSupabaseUrl(LOCAL, new URL(page))).toBe(LOCAL);
    },
  );

  it.each([LOCAL, "http://localhost:54321"])(
    "goes through the app when %s is not reachable from the page",
    (url) => {
      expect(browserSupabaseUrl(url, new URL(`${PREVIEW}/dashboard`))).toBe(
        `${PREVIEW}/supabase-proxy`,
      );
    },
  );

  it.each(["http://localhost:3000", PREVIEW])(
    "calls a hosted Supabase directly from %s",
    (page) => {
      expect(browserSupabaseUrl(HOSTED, new URL(page))).toBe(HOSTED);
    },
  );
});

describe("authCookieName", () => {
  it.each([LOCAL, "http://localhost:54321", "http://[::1]:54321", HOSTED])(
    "matches the name supabase-js picks for %s",
    (url) => {
      const client = createClient(url, "key") as unknown as { storageKey: string };
      expect(authCookieName(url)).toBe(client.storageKey);
    },
  );
});

describe("browser client", () => {
  function clientArgs(supabaseUrl: string, page?: string) {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseUrl);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "key");
    if (page) vi.stubGlobal("window", { location: new URL(page) });
    createAppClient();
    return createBrowserClient.mock.lastCall;
  }

  it("keeps the server's cookie name when going through the app", () => {
    expect(clientArgs(LOCAL, PREVIEW)).toEqual([
      `${PREVIEW}/supabase-proxy`,
      "key",
      { cookieOptions: { name: "sb-127-auth-token" } },
    ]);
  });

  it.each([
    ["a local page", LOCAL, "http://localhost:3000"],
    ["a hosted Supabase", HOSTED, PREVIEW],
    ["server rendering", LOCAL, undefined],
  ])("changes nothing for %s", (_case, url, page) => {
    expect(clientArgs(url, page)).toEqual([url, "key", undefined]);
  });
});

describe("Supabase rewrites", () => {
  it("forwards only the auth, data and Realtime APIs of a local Supabase", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", LOCAL);
    expect(await nextConfig.rewrites!()).toEqual([
      {
        source: "/supabase-proxy/:api(auth|rest|realtime)/v1/:path*",
        destination: `${LOCAL}/:api/v1/:path*`,
      },
    ]);
  });

  it.each([HOSTED, "", "your-project-url"])("adds nothing when the URL is %j", async (url) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    expect(await nextConfig.rewrites!()).toEqual([]);
  });
});

describe("proxy matcher", () => {
  const runsOn = (url: string) =>
    unstable_doesMiddlewareMatch({ config: proxyConfig, nextConfig: {}, url });

  it("skips forwarded Supabase calls", () => {
    expect(runsOn("/supabase-proxy/auth/v1/user")).toBe(false);
  });

  it.each(["/", "/dashboard", "/details/transaction/1", "/auth/login"])("runs on %s", (url) => {
    expect(runsOn(url)).toBe(true);
  });
});
