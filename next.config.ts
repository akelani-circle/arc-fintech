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

import type { NextConfig } from "next";
import { SUPABASE_PROXY_PATH, isLoopback } from "./lib/supabase/browser-url";

const nextConfig: NextConfig = {
  // Lets the Arc Studio preview use the dev server. Dev only: no effect on `next start`.
  allowedDevOrigins: ["*.preview.studio.arc.io"],
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Next 16.5 type-checks with the tsc CLI, which also checks test files.
    // The compiler API skips *.test.* files, as `next build` did before.
    useTypeScriptCli: false,
  },
  // Lets a hosted preview reach a local Supabase (see lib/supabase/browser-url.ts).
  async rewrites() {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    if (!URL.canParse(url) || !isLoopback(new URL(url).hostname)) return [];
    return [
      {
        source: `${SUPABASE_PROXY_PATH}/:api(auth|rest|realtime)/v1/:path*`,
        destination: `${new URL(url).origin}/:api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
