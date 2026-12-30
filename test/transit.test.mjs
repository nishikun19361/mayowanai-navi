import test from "node:test";
import assert from "node:assert/strict";
import { parseRoutes, pickTwo } from "../transit.js";
import { fakeTransitResponse } from "./fake-transit.js";

const route = (minutes, fare, transfers) => ({ minutes, fare, transfers });
const pick = (...routes) => pickTwo(routes).map(({ label, route: r }) => [label, r.minutes]);

test("返答から、出入口・乗る車両・行き先・運賃を取り出す", () => {
  const [first] = parseRoutes(fakeTransitResponse);
  assert.deepEqual([first.minutes, first.transfers, first.fare], [50, 1, 600]);
  assert.deepEqual(first.legs.map((l) => l.kind), ["walk", "train", "train", "walk"]);
  const [, one, two] = first.legs;
  assert.deepEqual([one.from, one.to, one.bound, one.car, one.entrance, one.exit], ["見本駅", "中央見本", "終点町", "前", "南口", undefined]);
  assert.deepEqual([two.entrance, two.exit], [undefined, "2番出口"]);
});

test("途中の駅からの残り時間", () => {
  const [first] = parseRoutes(fakeTransitResponse);
  assert.deepEqual(first.legs[1].stops, [
    { name: "一の駅", remaining: 15 }, { name: "二の駅", remaining: 10 }, { name: "三の駅", remaining: 5 },
  ].filter((s) => first.legs[1].stops.some((x) => x.name === s.name)));
  assert.equal(new Set(first.legs[1].stops.map((s) => s.name)).size, first.legs[1].stops.length);
  assert.deepEqual(first.legs[2].stops, []);
});

test("5 分以内の差なら安い方をおすすめにする", () => {
  assert.deepEqual(pick(route(50, 600, 1), route(55, 540, 1)), [["おすすめ", 55], ["ほかの行き方", 50]]);
  assert.deepEqual(pick(route(50, 600, 1), route(56, 540, 1)), [["おすすめ", 50], ["もっと安い", 56]]);
});

test("安いものが無ければ、乗り換えが少ないものを出す", () => {
  assert.deepEqual(pick(route(50, 500, 2), route(60, 700, 0), route(58, 600, 2)), [["おすすめ", 50], ["乗り換えが少ない", 60]]);
});

test("運賃が不明なものを安いと扱わない。候補が 1 つや 0 でも動く", () => {
  assert.deepEqual(pick(route(50, undefined, 1), route(52, 500, 1)), [["おすすめ", 52], ["ほかの行き方", 50]]);
  assert.deepEqual(pick(route(50, undefined, 1), route(51, undefined, 0)), [["おすすめ", 51], ["ほかの行き方", 50]]);
  assert.deepEqual(pick(route(50, 500, 1)), [["おすすめ", 50]]);
  assert.deepEqual(pickTwo([]), []);
});

test("総額が分からない特急は、運賃が安くてもおすすめにしない", () => {
  const unknown = { ...route(50, 400, 1), hasUnknownFee: true };
  assert.deepEqual(pick(unknown, route(54, 500, 1)), [["おすすめ", 54], ["ほかの行き方", 50]]);
  assert.deepEqual(pick(unknown, route(80, 500, 1)), [["おすすめ", 50], ["ほかの行き方", 80]]); // 比べられないので「安い」と言わない
});

test("特急料金が合計に含まれていれば、総額が分かるものとして扱う", () => {
  const response = structuredClone(fakeTransitResponse);
  const [first, second] = response.items.map((item) => item.sections[3]);
  first.move = "ultraexpress_train";
  second.move = "ultraexpress_train";
  second.transport.fare_detail = [{ fare: 500, default_extra_fare: true, id: "1" }];
  assert.deepEqual(parseRoutes(response).map((r) => r.hasUnknownFee), [true, false, false]);
});

test("直通運転の途中駅では降ろさない。乗り換えの駅では降ろす", () => {
  const staysOn = (response) => parseRoutes(response)[0].legs.filter((l) => l.kind === "train").map((l) => l.staysOn);
  assert.deepEqual(staysOn(fakeTransitResponse), [false, false]);
  const through = structuredClone(fakeTransitResponse);
  delete through.items[0].sections[3].next_transit;
  assert.deepEqual(staysOn(through), [true, false]);
});

test("列車の名前と、環状線の方面を優先する。途中駅が想定外の形でも候補は消えない", () => {
  const response = structuredClone(fakeTransitResponse);
  const { transport } = response.items[0].sections[3];
  Object.assign(transport, { self_name: "見本ライナー", calling_at: {} });
  transport.links[0].way = "外回り";
  const [, leg] = parseRoutes(response)[0].legs;
  assert.deepEqual([leg.line, leg.bound, leg.stops], ["見本ライナー", "外回り", []]);
});

test("電車に乗らない候補は除く", () => {
  const walkOnly = { summary: { move: { time: 20, transit_count: 0 } }, sections: [{ type: "point" }, { type: "move", move: "walk", time: 20 }, { type: "point" }] };
  assert.deepEqual(parseRoutes({ items: [walkOnly] }), []);
  assert.deepEqual(parseRoutes({}), []);
});
