/** Rolling latency samples with p50/p95, used for the input-latency HUD (NFR-PERF-3). */
export class LatencyMeter {
  private readonly samples: number[] = []

  constructor(private readonly capacity = 240) {}

  record(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.samples.push(ms)
    if (this.samples.length > this.capacity) this.samples.shift()
  }

  get count(): number {
    return this.samples.length
  }

  percentile(p: number): number {
    if (this.samples.length === 0) return 0
    const sorted = [...this.samples].sort((a, b) => a - b)
    const rank = Math.ceil((p / 100) * sorted.length) - 1
    const index = Math.min(sorted.length - 1, Math.max(0, rank))
    return sorted[index]
  }

  summary(): { count: number; p50: number; p95: number } {
    return { count: this.count, p50: this.percentile(50), p95: this.percentile(95) }
  }
}
