/**
 * Copyright 2026 Circle Internet Group, Inc.  All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, expect, it } from "vitest"
import {
  DB_BLOCKCHAIN_TO_ONRAMP_CHAIN,
  DB_BLOCKCHAIN_TO_ONRAMP_NETWORK,
} from "@/lib/circle/onramp-chains"

describe("onramp chain maps", () => {
  it("gives every onramp-capable wallet chain a widget network", () => {
    expect(Object.keys(DB_BLOCKCHAIN_TO_ONRAMP_NETWORK).sort()).toEqual(
      Object.keys(DB_BLOCKCHAIN_TO_ONRAMP_CHAIN).sort()
    )
  })

  it("scopes each wallet chain to its own network", () => {
    expect(DB_BLOCKCHAIN_TO_ONRAMP_NETWORK).toEqual({
      "ETH-SEPOLIA": "ethereum",
      "BASE-SEPOLIA": "base",
      "AVAX-FUJI": "avalanche",
      "ARC-TESTNET": "arc",
    })
  })
})
