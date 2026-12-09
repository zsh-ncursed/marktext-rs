import { describe, expect, it } from 'vitest'

import { LatencyMeter } from './latency'

describe('LatencyMeter', () => {
  it('reports zero for an empty window', () => {
    const meter = new LatencyMeter()
    expect(meter.percentile(95)).toBe(0)
    expect(meter.count).toBe(0)
  })

  it('computes p95 over the window', () => {
    const meter = new LatencyMeter(10)
    for (let value = 1; value <= 20; value += 1) meter.record(value)
    expect(meter.count).toBe(10)
    expect(meter.percentile(50)).toBe(15)
    expect(meter.percentile(95)).toBe(20)
  })

  it('ignores invalid samples', () => {
    const meter = new LatencyMeter()
    meter.record(Number.NaN)
    meter.record(-1)
    expect(meter.count).toBe(0)
  })
})
