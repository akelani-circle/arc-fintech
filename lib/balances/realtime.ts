/**
 * Copyright 2026 Circle Internet Group, Inc.  All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  RealtimePostgresChangesPayload,
  RealtimeSystemPayload,
  SupabaseClient,
} from "@supabase/supabase-js"
import type { FullTransaction, FullWallet } from "./types"

export const POLL_INTERVAL_MS = 3_000

type RowChange<T> =
  | { eventType: "INSERT" | "UPDATE"; newRow: T; oldId?: undefined }
  | { eventType: "DELETE"; newRow?: undefined; oldId: string }

type WatchArgs = {
  supabase: SupabaseClient
  userId: string
  /** Rows the caller has already loaded. Only later changes are reported. */
  wallets: FullWallet[]
  transactions: FullTransaction[]
  onWalletChange: (change: RowChange<FullWallet>) => void
  onTransactionChange: (change: RowChange<FullTransaction>) => void
}

type Row = { id: string }

// Rows are flat, and Realtime and the REST API format their values the same way.
function isSameRow<T extends Row>(a: T, b: T): boolean {
  return (Object.keys(b) as (keyof T)[]).every((key) => a[key] === b[key])
}

/**
 * Remembers the rows of one table and reports each change once, whether it
 * arrives as a Realtime event or is found by loading the table again.
 */
class TableTracker<T extends Row> {
  private rows: Map<string, T>
  // Events received during a load, which its result may not include yet.
  private eventsDuringLoad: RowChange<T>[] | null = null

  constructor(rows: T[], private onChange: (change: RowChange<T>) => void) {
    this.rows = new Map(rows.map((row) => [row.id, row]))
  }

  loadStarted() {
    this.eventsDuringLoad = []
  }

  /** `loaded` is null when the load failed. */
  loadFinished(loaded: T[] | null) {
    const events = this.eventsDuringLoad ?? []
    this.eventsDuringLoad = null
    if (!loaded) return

    // Oldest first, because the handlers put each new row on top.
    const latest = new Map([...loaded].reverse().map((row) => [row.id, row]))
    for (const change of events) TableTracker.apply(latest, change)

    const deletedIds = [...this.rows.keys()].filter((id) => !latest.has(id))
    for (const newRow of latest.values()) {
      const eventType = this.rows.has(newRow.id) ? "UPDATE" : "INSERT"
      this.report({ eventType, newRow })
    }
    for (const oldId of deletedIds) {
      this.report({ eventType: "DELETE", oldId })
    }
  }

  onEvent(payload: RealtimePostgresChangesPayload<T>) {
    const change: RowChange<T> =
      payload.eventType === "DELETE"
        ? { eventType: "DELETE", oldId: (payload.old as Row).id }
        : { eventType: payload.eventType, newRow: payload.new }
    this.eventsDuringLoad?.push(change)
    this.report(change)
  }

  private report(change: RowChange<T>) {
    if (TableTracker.apply(this.rows, change)) this.onChange(change)
  }

  /** Returns whether the change was news, rather than already in `rows`. */
  private static apply<T extends Row>(
    rows: Map<string, T>,
    change: RowChange<T>
  ): boolean {
    if (change.eventType === "DELETE") return rows.delete(change.oldId)

    const { eventType, newRow } = change
    const known = rows.get(newRow.id)
    const isNews =
      eventType === "INSERT" ? !known : !!known && !isSameRow(known, newRow)
    if (isNews) rows.set(newRow.id, newRow)
    return isNews
  }
}

/**
 * Reports every change to the user's wallets and transactions, for the entire
 * app. Pulled out of the provider so the provider stays focused on state
 * composition rather than channel plumbing.
 *
 * Changes come from a single Realtime channel. While it is not connected (some
 * hosts block websockets), the tables are polled instead. Each time it connects,
 * they load once more to pick up anything missed.
 *
 * Returns a function that stops watching.
 */
export function watchBalances({
  supabase,
  userId,
  wallets,
  transactions,
  onWalletChange,
  onTransactionChange,
}: WatchArgs): () => void {
  const walletTracker = new TableTracker(wallets, onWalletChange)
  const transactionTracker = new TableTracker(transactions, onTransactionChange)
  let live = false
  let stopped = false
  let loading = false
  let loadAgain = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const fetchRows = (table: "wallets" | "transactions") =>
    supabase
      .from(table)
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .throwOnError()

  async function fetchLatest() {
    try {
      // Without this user's session the tables look empty, not deleted.
      const { data } = await supabase.auth.getSession()
      if (data.session?.user.id !== userId) return null

      const [walletsRes, txRes] = await Promise.all([
        fetchRows("wallets"),
        fetchRows("transactions"),
      ])
      return {
        wallets: walletsRes.data as FullWallet[],
        transactions: txRes.data as FullTransaction[],
      }
    } catch (error) {
      if (!stopped) console.error("Error loading balance changes:", error)
      return null
    }
  }

  async function load() {
    clearTimeout(timer)
    if (loading) {
      loadAgain = true
      return
    }
    loading = true

    let failed: boolean
    do {
      loadAgain = false
      walletTracker.loadStarted()
      transactionTracker.loadStarted()
      const latest = await fetchLatest()
      if (stopped) return
      failed = latest === null
      walletTracker.loadFinished(latest?.wallets ?? null)
      transactionTracker.loadFinished(latest?.transactions ?? null)
    } while (loadAgain)

    loading = false
    if (!live || failed) timer = setTimeout(load, POLL_INTERVAL_MS)
  }

  function setLive(isLive: boolean) {
    if (stopped) return
    const wasLive = live
    live = isLive
    if (live || wasLive) void load()
  }

  const filter = `user_id=eq.${userId}`
  const channel = supabase
    .channel("balance-context-realtime")
    .on<FullWallet>(
      "postgres_changes",
      { event: "*", schema: "public", table: "wallets", filter },
      (payload) => walletTracker.onEvent(payload)
    )
    .on<FullTransaction>(
      "postgres_changes",
      { event: "*", schema: "public", table: "transactions", filter },
      (payload) => transactionTracker.onEvent(payload)
    )
    // SUBSCRIBED only means the channel was joined. Changes are really being
    // delivered once the server sends this message, up to seconds later.
    .on("system", {}, ({ extension, status }: RealtimeSystemPayload) => {
      if (extension === "postgres_changes") setLive(status === "ok")
    })
    .subscribe((status) => {
      if (status !== "SUBSCRIBED") setLive(false)
    })

  timer = setTimeout(load, POLL_INTERVAL_MS)

  return () => {
    stopped = true
    clearTimeout(timer)
    void supabase.removeChannel(channel)
  }
}

/**
 * Tiny LRU-ish set used to dedupe Realtime updates that fire twice during
 * Bridge Kit settlement. Kept here so it can be unit-tested without booting
 * the React tree.
 */
export class ProcessedSet {
  private set = new Set<string>()
  constructor(private maxSize = 100, private trimTo = 50) {}

  has(id: string) {
    return this.set.has(id)
  }

  add(id: string) {
    this.set.add(id)
    if (this.set.size > this.maxSize) {
      const ids = Array.from(this.set)
      this.set = new Set(ids.slice(-this.trimTo))
    }
  }
}
