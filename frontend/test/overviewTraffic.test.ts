import assert from "node:assert/strict";
import test from "node:test";

import { TrafficHistory, trafficRangeStart, trafficTrendOption } from "../src/features/overview/trafficProjection.ts";

const now = new Date(2026, 11, 18, 12).getTime();
const day = 86_400_000;

test("range controls select the same cross-month rates, chart peaks and adjacent counter deltas", () => {
  const history = new TrafficHistory();
  for (const [age, rate] of [[32, 500], [23, 400], [12, 300], [3, 200], [0, 100]]) {
    const at = now - age * day;
    history.append({ at: at - 1000, up: 1, down: rate, upTotal: 9000, downTotal: 99000 });
    history.append({ at, up: 2, down: rate, upTotal: 9000 + rate, downTotal: 99000 + 2 * rate });
  }
  assert.equal(trafficRangeStart("month", now), new Date(2026, 11, 1).getTime());
  for (const [range, peak, average, up] of [
    ["24h", 100, 100, 100], ["7d", 200, 150, 300], ["30d", 400, 250, 1000], ["month", 300, 200, 600],
  ] as const) {
    const result = history.project(range, now);
    assert.equal(result.peak, peak);
    assert.equal(result.average, average);
    assert.deepEqual(result.bytes, { up, down: 2 * up, total: 3 * up });
    const option = trafficTrendOption(result, { series: "teal", tooltipBackground: "white", tooltipBorder: "gray", tooltipText: "black" });
    const bars = (option.series as Array<{data: number[][]}>)[0]!.data;
    assert.equal(Math.max(...bars.map(bar => bar[1]!)), peak);
    assert.equal(result.gaps, range !== "24h");
  }
});

test("missing baselines, disconnected streams, counter resets and gaps never fabricate volume", () => {
  const history = new TrafficHistory();
  assert.equal(history.project("month", now).peak, null);
  const start = trafficRangeStart("month", now);
  for (const [offset, value] of [[-1, 200], [0, 300], [1, 20], [10, 900], [11, 1000]]) {
    if (offset === 11) history.interrupt();
    history.append({ at: start + offset * 1000, down: 0, up: 0, upTotal: value, downTotal: value });
  }
  const partial = history.project("month", now);
  assert.equal(partial.first, start);
  assert.equal(partial.bytes, null);
  assert.equal(partial.gaps, true);
  assert.equal(partial.peak, 0);
});

test("minute aggregation retains old peaks and sample weights with a bounded chart", () => {
  const history = new TrafficHistory();
  for (let i = 0; i <= 300; i++) {
    history.append({ at: now - (300 - i) * 1000, up: 0, down: i ? 1 : 302, upTotal: i, downTotal: i * 2 });
  }
  const result = history.project("24h", now);
  assert.equal(result.peak, 302);
  assert.equal(result.average, 2);
  assert.deepEqual(result.bytes, { up: 300, down: 600, total: 900 });
  assert.ok(result.bars.length <= 120);
});

test("old minutes are clipped to exact rolling boundaries, including the first counter baseline", () => {
  for (const range of ["24h", "7d", "30d", "month"] as const) {
    const end = now + 31_500;
    const start = trafficRangeStart(range, end);
    const history = new TrafficHistory();
    for (let i = -2; i <= 150; i++) {
      if (i === 2) history.interrupt();
      history.append({ at: start + i * 1000, up: 1, down: i < 0 ? 999 : i === 0 ? 301 : 1,
        upTotal: 100 + i, downTotal: 200 + 2 * i });
    }
    const result = history.project(range, end);
    assert.equal(result.first, start);
    assert.equal(result.last, start + 150_000);
    assert.equal(result.count, 151);
    assert.equal(result.peak, 301);
    assert.equal(result.average, 451 / 151);
    assert.deepEqual(result.bytes, { up: 149, down: 298, total: 447 });
    assert.equal(result.gaps, true);
    assert.deepEqual(result.bars[0], [start, 301]);
    if (range === "month") continue;
    const moved = history.project(range, end + 1500);
    assert.equal(moved.first, start + 2000);
    assert.equal(moved.peak, 1);
    assert.equal(moved.average, 1);
    assert.equal(moved.count, 149);
    assert.deepEqual(moved.bytes, { up: 148, down: 296, total: 444 });
  }
});
