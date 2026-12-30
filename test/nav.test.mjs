import test from "node:test";
import assert from "node:assert/strict";
import * as nav from "../nav.js";

const BASE = { lat: 35.7, lng: 139.77 };
/** 基準点から東に x m、北に y m の座標 */
const at = (x, y) => ({
  lat: BASE.lat + y / 111195,
  lng: BASE.lng + x / (111195 * Math.cos((BASE.lat * Math.PI) / 180)),
});
const near = (actual, expected, tolerance = 1) =>
  assert.ok(Math.abs(nav.angleDiff(expected, actual)) <= tolerance, `${actual} は ${expected} 付近のはず`);

test("距離と方位", () => {
  assert.ok(Math.abs(nav.distanceMeters(at(0, 0), at(30, 40)) - 50) < 0.5);
  near(nav.bearing(at(0, 0), at(0, 100)), 0);
  near(nav.bearing(at(0, 0), at(100, 0)), 90);
  near(nav.bearing(at(0, 0), at(-100, 0)), 270);
});

test("角度の差は北をまたいでも正しい", () => {
  assert.equal(nav.angleDiff(350, 10), 20);
  assert.equal(nav.angleDiff(10, 350), -20);
});

test("曲がる向き: Google の表記は大文字・小文字どちらでも読める", () => {
  assert.equal(nav.classifyTurn("TURN_LEFT", 0, 0), "left");
  assert.equal(nav.classifyTurn("turn-slight-right", 0, 0), "slight-right");
  assert.equal(nav.classifyTurn("UTURN_LEFT", 0, 0), "uturn");
});

test("曲がる向き: 表記が無ければ角度で決める", () => {
  assert.equal(nav.classifyTurn(undefined, 0, 90), "right");
  assert.equal(nav.classifyTurn("", 0, 270), "left");
  assert.equal(nav.classifyTurn(undefined, 350, 5), "straight");
  assert.equal(nav.classifyTurn(undefined, 0, 180), "uturn");
});

test("カード: 直進はまとめ、階段の注意は残す", () => {
  const goal = at(100, 205);
  const cards = nav.buildCards(
    [
      { path: [at(0, 0), at(0, 100)], distanceMeters: 100, maneuver: "DEPART", instructions: "北へ" },
      { path: [at(0, 100), at(0, 200)], distanceMeters: 100, maneuver: "STRAIGHT", instructions: "階段を上る" },
      { path: [at(0, 200), at(100, 200)], distanceMeters: 100, maneuver: "TURN_RIGHT", instructions: "右折" },
    ],
    goal,
  );
  assert.deepEqual(cards.map((c) => c.kind), ["start", "turn", "arrive"]);
  assert.equal(cards[0].nextDistance, 200);
  near(cards[0].outBearing, 0);
  assert.equal(cards[1].turn, "right");
  assert.equal(cards[1].walkDistance, 200);
  assert.deepEqual(cards[1].notes, ["階段を上る"]);
  near(cards[1].inBearing, 0);
  near(cards[1].outBearing, 90);
  assert.equal(cards[2].point, goal);
  assert.equal(cards[2].walkDistance, 100);
});

test("カード: ルートが空なら空", () => assert.deepEqual(nav.buildCards([], at(0, 0)), []));

test("矢印は、着いていない角を先取りせず、道なりに少し先を指す", () => {
  const path = [at(0, 0), at(0, 100), at(100, 100)];
  for (const y of [10, 55, 70]) {
    near(nav.bearing(at(0, y), nav.locateOnPath(path, at(0, y)).ahead), 0);
  }
  const onSecond = nav.locateOnPath(path, at(50, 103));
  near(nav.bearing(at(50, 100), onSecond.ahead), 90);
  assert.ok(Math.abs(onSecond.remaining - 50) < 1);
  assert.ok(Math.abs(onSecond.offset - 3) < 0.2);
});

test("逆走や行き過ぎでは、残り＋横ずれが増える", () => {
  const total = (p) => {
    const { remaining, offset } = nav.locateOnPath([at(0, 0), at(0, 100)], p);
    return remaining + offset;
  };
  assert.ok(Math.abs(total(at(0, -50)) - 150) < 1);
  assert.ok(Math.abs(total(at(0, 150)) - 50) < 1);
});

test("短い折れの先に長い直線があっても、最初の向きを間違えない", () => {
  const cards = nav.buildCards([
    { path: [at(0, 0), at(0, 15), at(200, 15)], distanceMeters: 215, maneuver: "DEPART" },
    { path: [at(200, 15), at(200, 30), at(0, 30)], distanceMeters: 215 },
  ], at(0, 30));
  near(cards[0].outBearing, 0);
  assert.equal(cards[1].turn, "left");
});

test("道の名前が変わるだけの指示でも、曲がっていれば角として扱う", () => {
  assert.equal(nav.classifyTurn("NAME_CHANGE", 0, 90), "right");
  assert.equal(nav.classifyTurn("NAME_CHANGE", 0, 5), "straight");
});

test("スマホの向き: 水平でも立てても同じ方位になる", () => {
  // alpha は反時計回りなので、東向きは 270
  for (const beta of [0, 45, 90]) near(nav.headingFromOrientation({ alpha: 270, beta, gamma: 0 }), 90);
  near(nav.headingFromOrientation({ alpha: 0, beta: 60, gamma: 0 }), 0);
});

test("向きの言葉", () => {
  assert.equal(nav.relativeDirection(10), "このまま前へ");
  assert.equal(nav.relativeDirection(-90), "左を向いて");
  assert.equal(nav.relativeDirection(170), "うしろです。振り向いて");
});

test("逆走の判定は GPS の誤差を考慮する", () => {
  assert.equal(nav.isMovingAway(100, 130, 10), false);
  assert.equal(nav.isMovingAway(100, 150, 10), true);
  assert.equal(nav.isMovingAway(100, 150, 80), false);
});

const arrive = (...fixes) => fixes.reduce(
  (previous, [remaining, offset, accuracy]) => nav.nextArrival(previous, { remaining, offset, accuracy }), nav.NOT_ARRIVED,
).state;

test("到着判定: 誤差が大きいときは曲がれと言わず、手前だと分かれば戻す", () => {
  assert.equal(arrive([44, 0, 45], [43, 0, 45]), "maybe");
  assert.equal(arrive([44, 0, 45], [43, 0, 45], [42, 0, 8]), "far");
});

test("到着判定: 精度の良い測位が 2 回続いたら着いたとみなす", () => {
  assert.equal(arrive([5, 2, 8]), "maybe");
  assert.equal(arrive([5, 2, 8], [3, 2, 8]), "at");
  assert.equal(arrive([5, 2, 8], [90, 0, 8], [5, 2, 8]), "maybe"); // 1 回だけの飛び
});

test("到着判定: 曲がった後に離れても、手前に戻ったとはみなさない", () => {
  assert.equal(arrive([5, 0, 8], [2, 0, 8], [0, 30, 8]), "at");
});

test("古い写真の判定", () => {
  const now = new Date(2026, 11, 30);
  assert.equal(nav.isOldPhoto("2023-12", now), true);
  assert.equal(nav.isOldPhoto("2024-01", now), false);
});

test("Yahoo!の URL", () => {
  const url = new URL(nav.yahooTransitUrl({
    from: "横浜", to: "東京都美術館", date: new Date(2027, 0, 6, 9, 5), sort: "cheap",
  }));
  const q = Object.fromEntries(url.searchParams);
  assert.equal(q.from, "横浜");
  assert.deepEqual([q.y, q.m, q.d, q.hh, q.m1, q.m2, q.type, q.s], ["2027", "01", "06", "09", "0", "5", "1", "1"]);
  assert.deepEqual([q.shin, q.ex, q.lb], ["1", "1", "1"]); // 無いと新幹線・特急・バスが候補から外れる
});

test("Yahoo!に渡す行き先は住所。記号の住所なら名前", () => {
  assert.equal(nav.yahooPlace({ name: "中央公園", address: "東京都新宿区西新宿2-11" }), "東京都新宿区西新宿2-11");
  assert.equal(nav.yahooPlace({ name: "中央公園", address: "PQ8F+2V 東京都 千代田区" }), "中央公園");
  assert.equal(nav.yahooPlace({ name: "中央公園" }), "中央公園");
});
