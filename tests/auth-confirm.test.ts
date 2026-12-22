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

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/auth/confirm/route";

const mocks = vi.hoisted(() => ({ verifyOtp: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { verifyOtp: mocks.verifyOtp } }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    mocks.redirect(path);
    throw new Error("NEXT_REDIRECT");
  },
}));

async function confirm(query: string) {
  await GET(new NextRequest(`http://localhost:3000/auth/confirm?${query}`)).catch(() => {});
  expect(mocks.redirect).toHaveBeenCalledTimes(1);
  return mocks.redirect.mock.lastCall![0];
}
const confirmNext = (next: string) =>
  confirm(`token_hash=hash&type=email&next=${encodeURIComponent(next)}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyOtp.mockResolvedValue({ error: null });
});

describe("GET /auth/confirm", () => {
  it.each(["/", "/dashboard", "/auth/update-password?a=1&b=//x#top", "/%2Fevil.com"])(
    "continues to %s",
    async (next) => {
      expect(await confirmNext(next)).toBe(next);
    },
  );

  it("continues to the home page by default", async () => {
    expect(await confirm("token_hash=hash&type=email")).toBe("/");
  });

  it.each([
    "https://evil.com",
    "//evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "/\t/evil.com",
    "/..//evil.com",
    "/./\\evil.com",
    "/a/../\\evil.com",
    "javascript:alert(1)",
    "evil.com",
    "",
  ])("does not leave the app for %j", async (next) => {
    expect(await confirmNext(next)).toBe("/");
  });

  it("shows an error for a bad token, and for none", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    expect(await confirm("token_hash=hash&type=email")).toBe("/auth/error?error=expired");
    mocks.redirect.mockClear();
    expect(await confirm("next=/dashboard")).toMatch(/^\/auth\/error/);
  });
});
