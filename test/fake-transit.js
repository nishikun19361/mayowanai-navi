// NAVITIME API（route_transit）の返答をまねた偽データ。形は公式仕様書に合わせ、駅と路線は架空。

const time = (minute) => new Date(Date.UTC(2027, 0, 6, 1, minute)).toISOString();
const point = (name, gateway) => ({ type: "point", name, ...(gateway && { gateway }) });
const walk = (from, minutes) => ({
  type: "move", move: "walk", line_name: "徒歩", time: minutes, distance: minutes * 80, from_time: time(from), to_time: time(from + minutes),
});
const train = (from, minutes, line, bound, car, stops = []) => ({
  type: "move", move: "local_train", line_name: line, time: minutes, from_time: time(from), to_time: time(from + minutes),
  transport: {
    name: line, getoff: car, links: [{ destination: { name: bound } }],
    calling_at: stops.map(([name, at]) => ({ name, from_time: time(at), to_time: time(at) })),
  },
});
const route = (minutes, transfers, fare, sections) => ({
  summary: { move: { time: minutes, transit_count: transfers, fare: { unit_0: fare + 5, unit_48: fare }, reference_fare: { lowest_total_ic: fare } } },
  // 次も電車なら乗り換えの印を付ける（本物は、直通運転のときには付かない）
  sections: sections.map((s, i) => (s.transport && sections[i + 2]?.transport ? { ...s, next_transit: true } : s)),
});

export const fakeTransitResponse = {
  items: [
    route(50, 1, 600, [
      point("start"), walk(0, 3), point("見本駅", "南口"),
      train(3, 20, "見本急行線", "終点町", "前", [["一の駅", 8], ["二の駅", 13], ["三の駅", 18]]),
      point("中央見本"), train(26, 14, "見本地下鉄", "東見本", "後"), point("美術館前", "2番出口"), walk(40, 10), point("goal"),
    ]),
    route(53, 1, 540, [
      point("start"), walk(0, 3), point("見本駅", "南口"),
      train(3, 26, "見本急行線", "終点町", "中", [["一の駅", 8], ["二の駅", 13], ["三の駅", 18], ["四の駅", 23]]),
      point("北見本"), train(32, 11, "北見本線", "港", undefined), point("美術館前", "2番出口"), walk(43, 10), point("goal"),
    ]),
    route(70, 2, 420, [
      point("start"), walk(0, 5), point("となり駅"), train(5, 55, "見本普通線", "山の手", "１・２"), point("公園口"), walk(60, 10), point("goal"),
    ]),
  ],
};
