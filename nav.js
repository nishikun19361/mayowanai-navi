// 道案内の計算だけを集めたファイル。画面にも Google にも依存しないので、単体でテストできる。
// 座標はすべて { lat, lng }、方位は北を 0 とした時計回りの度数。

const EARTH_RADIUS_M = 6371000;
const toRad = (deg) => (deg * Math.PI) / 180;
const toDeg = (rad) => (rad * 180) / Math.PI;

export const normalizeDegrees = (deg) => ((deg % 360) + 360) % 360;

/** from から見て to が左右どちらに何度ずれているか（右がプラス、-180〜180） */
export const angleDiff = (from, to) => normalizeDegrees(to - from + 180) - 180;

export function distanceMeters(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function bearing(a, b) {
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLng);
  return normalizeDegrees(toDeg(Math.atan2(y, x)));
}

const interpolate = (a, b, ratio) => ({
  lat: a.lat + (b.lat - a.lat) * ratio,
  lng: a.lng + (b.lng - a.lng) * ratio,
});

/** path の先頭から道なりにちょうど meters 進んだ点。短い道なら終点 */
function pointAfter(path, meters) {
  let rest = meters;
  for (let i = 1; i < path.length; i++) {
    const length = distanceMeters(path[i - 1], path[i]);
    if (length > 0 && length >= rest) return interpolate(path[i - 1], path[i], rest / length);
    rest -= length;
  }
  return path.at(-1);
}

// 長く取ると次の折れ曲がりの向きが混ざり、短すぎると座標の細かいぶれを拾う
const BEARING_SPAN_M = 10;
const startBearing = (path) => bearing(path[0], pointAfter(path, BEARING_SPAN_M));
const endBearing = (path) => {
  const reversed = [...path].reverse();
  return bearing(pointAfter(reversed, BEARING_SPAN_M), reversed[0]);
};

/** 線分 a-b の上で p に一番近い点（数百 m の範囲なので平面とみなす） */
function closestOnSegment(a, b, p) {
  const lngScale = Math.cos(toRad(a.lat));
  const [dx, dy] = [(b.lng - a.lng) * lngScale, b.lat - a.lat];
  const [px, py] = [(p.lng - a.lng) * lngScale, p.lat - a.lat];
  const lengthSquared = dx * dx + dy * dy;
  const ratio = lengthSquared === 0 ? 0 : (px * dx + py * dy) / lengthSquared;
  return interpolate(a, b, Math.min(1, Math.max(0, ratio)));
}

const pathLength = (path) =>
  path.slice(1).reduce((sum, point, i) => sum + distanceMeters(path[i], point), 0);

/**
 * 現在地を道の上に当てはめる。
 * remaining: 道なりの残り距離 / offset: 道からの横ずれ / ahead: 矢印が指す、道なりに少し先の点
 */
export function locateOnPath(path, position, aheadMeters = 25) {
  let best;
  for (let i = 1; i < path.length; i++) {
    const point = closestOnSegment(path[i - 1], path[i], position);
    const offset = distanceMeters(position, point);
    if (!best || offset < best.offset) best = { offset, rest: [point, ...path.slice(i)] };
  }
  return {
    offset: best.offset,
    remaining: pathLength(best.rest),
    ahead: pointAfter(best.rest, aheadMeters),
  };
}

const TURN_LABELS = {
  straight: "まっすぐ",
  "slight-left": "ななめ左",
  "slight-right": "ななめ右",
  left: "左",
  right: "右",
  "sharp-left": "鋭く左",
  "sharp-right": "鋭く右",
  uturn: "うしろへ折り返し",
};
export const turnLabel = (turn) => TURN_LABELS[turn];

/** Google の maneuver（TURN_LEFT / turn-left のどちらの表記でも可）を優先し、無ければ角度で決める */
export function classifyTurn(maneuver, inBearing, outBearing) {
  const m = (maneuver ?? "").toLowerCase().replaceAll("_", "-");
  if (m.includes("uturn")) return "uturn";
  const side = m.match(/left|right/)?.[0];
  if (side) {
    const strength = m.match(/slight|sharp/)?.[0];
    return strength ? `${strength}-${side}` : side;
  }
  if (m === "straight") return "straight";

  const diff = angleDiff(inBearing, outBearing);
  const size = Math.abs(diff);
  const direction = diff < 0 ? "left" : "right";
  if (size < 30) return "straight";
  if (size < 60) return `slight-${direction}`;
  if (size < 150) return direction;
  return "uturn";
}

const NOTABLE = /階段|歩道橋|エスカレーター|エレベーター|横断|地下|トンネル|橋/;

/**
 * Google のルートを「1 画面 = 1 つの行動」のカードに直す。
 * 直進だけの指示は前の区間にまとめ、階段などの注意だけ notes に残す。
 * steps: [{ path, distanceMeters, maneuver, instructions }]
 */
export function buildCards(steps, destination) {
  const usable = steps.filter((s) => s.path.length >= 2);
  if (usable.length === 0) return [];

  const legs = [];
  for (const step of usable) {
    const previous = legs.at(-1);
    const notes = NOTABLE.test(step.instructions ?? "") ? [step.instructions] : [];
    if (previous) {
      const inBearing = endBearing(previous.path);
      const outBearing = startBearing(step.path);
      const turn = classifyTurn(step.maneuver, inBearing, outBearing);
      if (turn !== "straight") {
        legs.push({ path: step.path, distance: step.distanceMeters, turn, inBearing, outBearing, notes });
        continue;
      }
      previous.path = [...previous.path, ...step.path.slice(1)];
      previous.distance += step.distanceMeters;
      previous.notes.push(...notes);
      continue;
    }
    legs.push({ path: step.path, distance: step.distanceMeters, outBearing: startBearing(step.path), notes });
  }

  // カード i を見ている間に歩くのは、その角の手前の区間（出発カードだけは最初の区間）
  const cards = legs.map((leg, i) => {
    const walking = legs[Math.max(i - 1, 0)];
    return {
      kind: i === 0 ? "start" : "turn",
      turn: leg.turn,
      point: leg.path[0],
      inBearing: leg.inBearing,
      outBearing: leg.outBearing,
      walkPath: walking.path,
      walkDistance: i === 0 ? 0 : walking.distance,
      nextDistance: leg.distance,
      isLastLeg: i === legs.length - 1,
      notes: walking.notes,
    };
  });
  const last = legs.at(-1);
  cards.push({
    kind: "arrive",
    point: destination,
    walkPath: last.path,
    walkDistance: last.distance,
    notes: last.notes,
  });
  return cards;
}

/**
 * スマホの向きセンサーの値から、体が向いている方位を出す。
 * 水平に持てば画面の上端、立てて持てば背面カメラの向きになる（両方の水平成分を足す）。
 * alpha/beta/gamma は W3C Device Orientation の定義（alpha は反時計回り）。
 */
export function headingFromOrientation({ alpha, beta, gamma }) {
  const [a, b, g] = [alpha, beta, gamma].map(toRad);
  const topEast = -Math.sin(a) * Math.cos(b);
  const topNorth = Math.cos(a) * Math.cos(b);
  const cameraEast = -Math.cos(a) * Math.sin(g) - Math.sin(a) * Math.sin(b) * Math.cos(g);
  const cameraNorth = -Math.sin(a) * Math.sin(g) + Math.cos(a) * Math.sin(b) * Math.cos(g);
  return normalizeDegrees(toDeg(Math.atan2(topEast + cameraEast, topNorth + cameraNorth)));
}

/** 今向いている方向に対して、進む方向を言葉にする */
export function relativeDirection(diff) {
  const size = Math.abs(diff);
  if (size <= 30) return "このまま前へ";
  if (size >= 135) return "うしろです。振り向いて";
  const side = diff < 0 ? "左" : "右";
  return size < 60 ? `少し${side}を向いて` : `${side}を向いて`;
}

/** 目標までの距離（道なりの残り＋横ずれ）が、最小だった時から GPS の誤差を超えて増えたら true */
export const isMovingAway = (closest, current, accuracy) =>
  current - closest > Math.max(40, accuracy);

export const NOT_ARRIVED = { state: "far", count: 0 };

/**
 * 測位のたびに呼び、角（目的地）に着いたかを判定する。
 * far: まだ先 / maybe: 誤差の範囲内なので断定しない / at: 着いた
 * 「曲がれ」と言ってよいのは at だけ。手前の別の角で曲がらせないため、精度の良い測位が 2 回続くことを条件にする。
 */
export function nextArrival(previous, { remaining, offset, accuracy }) {
  // 曲がった後は横ずれだけが増えるので、道なりの残りが長いなら本当にまだ手前にいる
  if (remaining >= Math.max(30, accuracy * 1.5)) return NOT_ARRIVED;
  const total = remaining + offset;
  if (accuracy <= 20 && total <= 15) {
    const count = previous.count + 1;
    return { state: count >= 2 || previous.state === "at" ? "at" : "maybe", count };
  }
  const isWithinError = total <= accuracy;
  return { state: isWithinError && previous.state === "far" ? "maybe" : previous.state, count: 0 };
}

/** 写真の撮影年月（YYYY-MM）が 3 年以上前か */
export function isOldPhoto(imageDate, now = new Date()) {
  const [year, month = 1] = imageDate.split("-").map(Number);
  return (now.getFullYear() - year) * 12 + (now.getMonth() + 1 - month) >= 36;
}

const PLUS_CODE = /[2-9CFGHJMPQRVWX]{4,8}\+[2-9CFGHJMPQRVWX]{2,3}/;

/**
 * Yahoo!に渡す行き先。「中央公園」のような各地にある名前だと別の場所が選ばれるので、住所を優先する。
 * 番地の無い場所の住所（PQ8F+2V のような記号）は Yahoo!が読めないので、名前にする。
 */
export const yahooPlace = ({ name, address }) => (address && !PLUS_CODE.test(address) ? address : name);

const YAHOO_SORT = { fast: 0, cheap: 1 };

/** date に出発する Yahoo!乗換案内の検索結果 URL。sort: "fast"（早い順）/ "cheap"（安い順） */
export function yahooTransitUrl({ from, to, date, sort }) {
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const params = new URLSearchParams({
    from,
    to,
    y: date.getFullYear(),
    m: String(date.getMonth() + 1).padStart(2, "0"),
    d: String(date.getDate()).padStart(2, "0"),
    hh: String(date.getHours()).padStart(2, "0"),
    m1: minutes[0],
    m2: minutes[1],
    type: 1,
    ticket: "ic",
    expkind: 1,
    ws: 3,
    // 指定しない乗り物は「使わない」扱いになる: 新幹線・有料特急・路線バス
    shin: 1,
    ex: 1,
    lb: 1,
    s: YAHOO_SORT[sort],
  });
  return `https://transit.yahoo.co.jp/search/result?${params}`;
}

const latLng = (p) => `${p.lat},${p.lng}`;

export const googleTransitUrl = (destination) =>
  `https://www.google.com/maps/dir/?${new URLSearchParams({
    api: 1, destination: latLng(destination), travelmode: "transit",
  })}`;

export const googleWalkUrl =(destination) =>
  `https://www.google.com/maps/dir/?${new URLSearchParams({
    api: 1, destination: latLng(destination), travelmode: "walking", dir_action: "navigate",
  })}`;

export const streetViewUrl = (point, heading, pano) =>
  `https://www.google.com/maps/@?${new URLSearchParams({
    api: 1, map_action: "pano", viewpoint: latLng(point), pano, heading: Math.round(heading),
  })}`;
