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

import type { SupabaseClient } from "@supabase/supabase-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { POLL_INTERVAL_MS, watchBalances } from "@/lib/balances/realtime"
import type { FullTransaction, FullWallet } from "@/lib/balances/types"

type Result = { wallets?: unknown[]; transactions?: unknown[] }

/** A Supabase client whose loads and Realtime messages the test controls. */
function fakeSupabase() {
  const loads: { table: string; resolve: (v: unknown) => void; reject: (e: Error) => void }[] = []
  const handlers: Record<string, (payload: unknown) => void> = {}
  let onStatus: (status: string) => void = () => {}
  const channel = {
    on: vi.fn((type: string, filter: { table?: string }, cb: (payload: unknown) => void) => {
      handlers[filter.table ?? type] = cb
      return channel
    }),
    subscribe: vi.fn((cb: typeof onStatus) => {
      onStatus = cb
      return channel
    }),
  }
  const session = { userId: "user" as string | null }
  const removeChannel = vi.fn()
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: session.userId ? { user: { id: session.userId } } : null },
      }),
    },
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        throwOnError: () =>
          new Promise((resolve, reject) => loads.push({ table, resolve, reject })),
      }
      return query
    },
    channel: () => channel,
    removeChannel,
  } as unknown as SupabaseClient
  const settle = () => vi.advanceTimersByTimeAsync(0)

  return {
    client,
    channel,
    session,
    removeChannel,
    /** Each load reads both tables. */
    loadCount: () => loads.length / 2,
    async finishLoad({ wallets = [], transactions = [] }: Result) {
      loads.at(-2)!.resolve({ data: wallets })
      loads.at(-1)!.resolve({ data: transactions })
      await settle()
    },
    async failLoad() {
      loads.at(-1)!.reject(new Error("offline"))
      await settle()
    },
    async status(status: string) {
      onStatus(status)
      await settle()
    },
    async system(status: string) {
      handlers.system({ extension: "postgres_changes", status })
      await settle()
    },
    event: (table: string, eventType: string, row: { id: string }) =>
      handlers[table]({
        eventType,
        new: eventType === "DELETE" ? {} : row,
        old: { id: row.id },
      }),
  }
}

const wallet = { id: "w1", address: "0xa" } as FullWallet
const pending = { id: "t1", status: "PENDING", tx_hash: null } as FullTransaction
const complete = { ...pending, status: "COMPLETE" } as FullTransaction
const t2 = { ...pending, id: "t2" }
const t3 = { ...pending, id: "t3" }
const known = { wallets: [wallet], transactions: [pending] }

let db: ReturnType<typeof fakeSupabase>
let stop: () => void
const onWalletChange = vi.fn()
const onTransactionChange = vi.fn()
const nextPoll = () => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
const goLive = async () => {
  await db.status("SUBSCRIBED")
  await db.system("ok")
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "error").mockImplementation(() => {})
  db = fakeSupabase()
  stop = watchBalances({ supabase: db.client, userId: "user", ...known, onWalletChange, onTransactionChange })
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe("watchBalances while Realtime is not connected", () => {
  it("polls, and reports nothing when nothing changed", async () => {
    for (let polls = 1; polls <= 3; polls++) {
      await nextPoll()
      expect(db.loadCount()).toBe(polls)
      // Key order differs between Realtime and REST rows.
      await db.finishLoad({ ...known, transactions: [{ tx_hash: null, status: "PENDING", id: "t1" }] })
    }
    expect(onWalletChange).not.toHaveBeenCalled()
    expect(onTransactionChange).not.toHaveBeenCalled()
  })

  it("reports what a poll finds like the matching events, once", async () => {
    const found = { wallets: [], transactions: [t3, t2, complete] }
    await nextPoll()
    await db.finishLoad(found)
    await nextPoll()
    await db.finishLoad(found)
    expect(onWalletChange.mock.calls).toEqual([[{ eventType: "DELETE", oldId: "w1" }]])
    expect(onTransactionChange.mock.calls).toEqual([
      [{ eventType: "UPDATE", newRow: complete }],
      [{ eventType: "INSERT", newRow: t2 }],
      [{ eventType: "INSERT", newRow: t3 }],
    ])
  })

  it("never overlaps loads when one is slow", async () => {
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5)
    expect(db.loadCount()).toBe(1)
  })

  it("keeps the rows and tries again after a failed load", async () => {
    await nextPoll()
    await db.failLoad()
    expect(onTransactionChange).not.toHaveBeenCalled()
    await nextPoll()
    expect(db.loadCount()).toBe(2)
  })

  it.each([null, "someone else"])("does not load with the session of %s", async (userId) => {
    db.session.userId = userId
    await nextPoll()
    expect(db.loadCount()).toBe(0)
    db.session.userId = "user"
    await nextPoll()
    expect(db.loadCount()).toBe(1)
  })
})

describe("watchBalances with Realtime", () => {
  it("keeps polling until changes are really being delivered", async () => {
    await db.status("SUBSCRIBED")
    await nextPoll()
    expect(db.loadCount()).toBe(1)
  })

  it("loads once on connecting, then stops polling", async () => {
    await goLive()
    expect(db.loadCount()).toBe(1)
    await db.finishLoad({ ...known, transactions: [complete] })
    expect(onTransactionChange).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 10)
    expect(db.loadCount()).toBe(1)
  })

  it("loads again when it connects in the middle of a load", async () => {
    await nextPoll()
    await goLive()
    expect(db.loadCount()).toBe(1)
    await db.finishLoad(known)
    expect(db.loadCount()).toBe(2)
  })

  it("tries again if the load on connecting fails", async () => {
    await goLive()
    await db.failLoad()
    await nextPoll()
    expect(db.loadCount()).toBe(2)
  })

  it.each(["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"])(
    "polls after %s, and stops again on reconnecting",
    async (lost) => {
      await goLive()
      await db.finishLoad(known)
      await db.status(lost)
      expect(db.loadCount()).toBe(2)
      await db.finishLoad(known)
      await nextPoll()
      expect(db.loadCount()).toBe(3)
      await db.finishLoad(known)

      await goLive()
      expect(db.loadCount()).toBe(4)
      await db.finishLoad(known)
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 10)
      expect(db.loadCount()).toBe(4)
    },
  )

  it("polls when the server stops delivering changes", async () => {
    await goLive()
    await db.finishLoad(known)
    await db.system("error")
    expect(db.loadCount()).toBe(2)
  })

  it("passes on inserts, updates and deletes", async () => {
    db.event("transactions", "INSERT", t2)
    db.event("transactions", "UPDATE", complete)
    db.event("transactions", "DELETE", t2)
    db.event("wallets", "DELETE", wallet)
    expect(onTransactionChange.mock.calls).toEqual([
      [{ eventType: "INSERT", newRow: t2 }],
      [{ eventType: "UPDATE", newRow: complete }],
      [{ eventType: "DELETE", oldId: "t2" }],
    ])
    expect(onWalletChange.mock.calls).toEqual([[{ eventType: "DELETE", oldId: "w1" }]])
  })

  it("does not repeat a change found by both an event and a load", async () => {
    await goLive()
    db.event("transactions", "INSERT", t2)
    await db.finishLoad({ ...known, transactions: [t2, complete] })
    db.event("transactions", "UPDATE", complete)
    db.event("transactions", "INSERT", t2)
    expect(onTransactionChange).toHaveBeenCalledTimes(2)
  })

  it("keeps changes that arrive while a load is running", async () => {
    await goLive()
    db.event("transactions", "INSERT", t2)
    db.event("transactions", "UPDATE", complete)
    db.event("wallets", "DELETE", wallet)
    onTransactionChange.mockClear()
    onWalletChange.mockClear()
    // Read before those changes were made.
    await db.finishLoad(known)
    expect(onTransactionChange).not.toHaveBeenCalled()
    expect(onWalletChange).not.toHaveBeenCalled()
  })
})

it("does nothing after it is stopped", async () => {
  await nextPoll()
  stop()
  await db.finishLoad({})
  await db.status("CLOSED")
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5)
  expect(db.removeChannel).toHaveBeenCalledWith(db.channel)
  expect(db.loadCount()).toBe(1)
  expect(onWalletChange).not.toHaveBeenCalled()
  expect(onTransactionChange).not.toHaveBeenCalled()
})
