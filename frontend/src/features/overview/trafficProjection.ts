import type { EChartsOption } from "echarts"

import { formatBytes } from "../../shared/format.ts"

export type TrafficRange = "24h" | "7d" | "30d" | "month"
type TrafficRates = { up: number; down: number; upTotal?: number; downTotal?: number }
export type TrafficSample = TrafficRates & { at: number; interrupted?: boolean }
type Bucket = {
  at: number; end: number; peak: number; sum: number; count: number
  up: number; down: number; intervals: number; gaps: number
}

export type TrafficChartPalette = {
  series: string
  tooltipBackground: string
  tooltipBorder: string
  tooltipText: string
}

const DAY = 86_400_000
const MINUTE = 60_000
const RECENT = 120
const MAX_INTERVAL = 2_500
const days = { "24h": 1, "7d": 7, "30d": 30 }

export function trafficRangeStart(range: TrafficRange, now: number) {
  if (range !== "month") return now - days[range] * DAY
  const date = new Date(now)
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime()
}

function counter(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0
}

function bucket(sample: TrafficSample, previous?: TrafficSample): Bucket {
  const duration = previous ? sample.at - previous.at : 0
  const continuous = previous && !sample.interrupted && duration > 0 && duration <= MAX_INTERVAL
  const result = { at: sample.at, end: sample.at, peak: sample.down, sum: sample.down, count: 1,
    up: 0, down: 0, intervals: 0, gaps: previous ? 1 : 0 }
  if (continuous && counter(previous.upTotal) && counter(previous.downTotal) &&
    counter(sample.upTotal) && counter(sample.downTotal) &&
    sample.upTotal >= previous.upTotal && sample.downTotal >= previous.downTotal) {
    result.up = sample.upTotal - previous.upTotal
    result.down = sample.downTotal - previous.downTotal
    result.intervals = 1
    result.gaps = 0
  }
  return result
}

function combine(left: Bucket, right: Bucket): Bucket {
  return { at: left.at, end: right.end, peak: Math.max(left.peak, right.peak),
    sum: left.sum + right.sum, count: left.count + right.count,
    up: left.up + right.up, down: left.down + right.down,
    intervals: left.intervals + right.intervals, gaps: left.gaps + right.gaps }
}

// Keep a compact per-sample record for the two minutes a rolling window can cut.
type Minute = { summary: Bucket; values: number[] | Float64Array }

function clipMinute({ values }: Minute, start: number, now: number, hasPrevious: boolean) {
  let result: Bucket | undefined
  for (let i = 0; i < values.length; i += 4) {
    const at = values[i]!
    if (at < start || at > now) continue
    const rate = values[i + 1]!
    const valid = hasPrevious && values[i + 2]! >= 0
    const item = { at, end: at, peak: rate, sum: rate, count: 1,
      up: valid ? values[i + 2]! : 0, down: valid ? values[i + 3]! : 0,
      intervals: valid ? 1 : 0, gaps: hasPrevious && !valid ? 1 : 0 }
    result = result ? combine(result, item) : item
    hasPrevious = true
  }
  return result
}

export class TrafficHistory {
  private readonly minutes: Minute[] = []
  private readonly recent: TrafficSample[] = []
  private prior?: TrafficSample
  private interrupted = false

  interrupt() { this.interrupted = true }

  append(sample: TrafficSample) {
    if (!counter(sample.down) || !counter(sample.up) || !Number.isFinite(sample.at)) {
      this.interrupt()
      return
    }
    if (this.recent.at(-1)?.at === sample.at) return
    this.recent.push({ ...sample, interrupted: this.interrupted })
    this.interrupted = false
    if (this.recent.length <= RECENT) return
    const oldest = this.recent.shift()!
    const last = this.minutes.at(-1)
    const item = bucket(oldest, this.prior)
    const values = [item.at, item.peak, item.intervals ? item.up : -1, item.down]
    if (last && Array.isArray(last.values) && Math.floor(last.summary.at / MINUTE) === Math.floor(oldest.at / MINUTE)) {
      last.summary = combine(last.summary, item)
      last.values.push(...values)
    } else {
      if (last) last.values = Float64Array.from(last.values)
      this.minutes.push({ summary: item, values })
    }
    this.prior = oldest
    while (this.minutes.length && this.minutes[0]!.summary.end < sample.at - 32 * DAY) this.minutes.shift()
  }

  project(range: TrafficRange, now: number) {
    const start = trafficRangeStart(range, now)
    const points: Bucket[] = []
    for (const minute of this.minutes) {
      const { summary } = minute
      if (summary.end < start || summary.at > now) continue
      const point = points.length && summary.end <= now ? summary : clipMinute(minute, start, now, points.length > 0)
      if (point) points.push(point)
    }
    let previous = points.length ? this.prior : undefined
    for (const sample of this.recent) {
      if (sample.at < start || sample.at > now) continue
      points.push(bucket(sample, previous))
      previous = sample
    }
    const totals = points.length ? points.reduce(combine) : null
    const bytes = totals?.intervals ? { up: totals.up, down: totals.down, total: totals.up + totals.down } : null
    const first = totals?.at
    const last = totals?.end
    const bars = new Map<number, number>()
    if (totals) {
      const width = Math.max(1, Math.ceil((totals.end - totals.at + 1) / RECENT))
      for (const point of points) {
        const at = totals.at + Math.floor((point.at - totals.at) / width) * width
        bars.set(at, Math.max(bars.get(at) ?? 0, point.peak))
      }
    }
    return { start, first, last, bytes, count: totals?.count ?? 0, peak: totals?.peak ?? null,
      average: totals ? totals.sum / totals.count : null,
      gaps: Boolean(totals?.gaps || (last !== undefined && now - last > MAX_INTERVAL) || this.interrupted),
      bars: Array.from(bars, ([at, down]) => [at, down]) }
  }
}

export function trafficTrendOption(
  projection: ReturnType<TrafficHistory["project"]>,
  palette: TrafficChartPalette,
): EChartsOption {
  return {
    animationDuration: 300,
    aria: {
      enabled: true,
      label: { description: `所选时段内 ${projection.count} 个下载速率样本，各柱为分段峰值` },
    },
    grid: { top: 0, right: 0, bottom: 0, left: 0 },
    tooltip: {
      trigger: "axis",
      confine: true,
      axisPointer: { type: "shadow" },
      backgroundColor: palette.tooltipBackground,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText },
      valueFormatter: (value) => `${formatBytes(Number(Array.isArray(value) ? value[1] : value))}/s`,
    },
    xAxis: {
      type: "time",
      show: false,
      boundaryGap: ["2%", "2%"],
    },
    yAxis: {
      type: "value",
      show: false,
      min: 0,
    },
    series: [
      {
        name: "下载速率",
        type: "bar",
        data: projection.bars,
        barMinHeight: 2,
        barWidth: Math.min(18, Math.max(2, Math.floor(400 / projection.bars.length))),
        itemStyle: {
          color: palette.series,
          opacity: 0.75,
          borderRadius: [2, 2, 0, 0],
        },
      },
    ],
  }
}
