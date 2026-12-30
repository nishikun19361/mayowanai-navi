import {
  angleDiff, bearing, buildCards, distanceMeters, googleTransitUrl, googleWalkUrl, headingFromOrientation,
  isMovingAway, isOldPhoto, locateOnPath, nextArrival, NOT_ARRIVED, relativeDirection, streetViewUrl, turnLabel, yahooPlace, yahooTransitUrl,
} from "./nav.js";
import { parseRoutes, pickTwo } from "./transit.js";
import { createGoogleProvider } from "./google.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const isDemo = new URLSearchParams(location.search).has("demo");
const STORAGE_KEY = "mayowanai-navi";
const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
const save = (values) => {
  Object.assign(saved, values);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
};

let provider;
let destination; // { name, address, location }
let trip; // { cards, index, map, closest, arrival }
let position; // { lat, lng, accuracy, receivedAt }
let heading;
let watchId;
let liveTimer;
let attempt = 0; // 検索のたびに増やし、中断された古い検索の結果を捨てるのに使う
let cancelChoice = () => {};

const WALKABLE_M = 1500; // 直線でこれ以下なら歩く（実際の道のりで約 25 分）
const MAX_STATIONS = 3;
const STATION_SURE_M = 100; // 現在地の誤差がこれを超えると、駅の近い順が入れ替わることがある
const GPS_STALE_MS = 15000;
const GPS_GOOD_M = 30;
const GPS_USABLE_M = 50;
const PHOTO_FAR_M = 15;

const showStatus = (text = "") => { $("status").textContent = text; };
const showScreen = (name) => {
  // スマホの「戻る」でページごと閉じないよう、検索画面から離れるときに履歴を 1 つ積む
  if (name !== "search-screen" && history.state !== "sub") history.pushState("sub", "");
  for (const id of ["search-screen", "choose-screen", "train-screen", "guide-screen"]) $(id).hidden = id !== name;
  showStatus();
  window.scrollTo(0, 0);
};

let homeMessage = "";
let isLeaving = false;

/** 進行中の検索と案内をやめて検索画面に戻る */
function goHome(message = "") {
  if (isLeaving) { // history.back() は後から効くので、2 回呼ぶとページごと閉じてしまう
    homeMessage = message || homeMessage;
    return;
  }
  attempt++;
  homeMessage = message;
  if (history.state === "sub") {
    isLeaving = true;
    history.back(); // 続きは popstate で行う
  } else {
    resetToHome();
  }
}

function resetToHome() {
  isLeaving = false;
  attempt++;
  cancelChoice();
  stopSensors();
  trip = undefined;
  showScreen("search-screen");
  setSearchEnabled(true);
  showStatus(homeMessage);
  homeMessage = "";
}

const setSearchEnabled = (enabled) =>
  document.querySelectorAll("#search-screen button, #walk").forEach((b) => { b.disabled = !enabled; });

/** ユーザーにそのまま見せてよい説明つきのエラー */
class UserError extends Error {}

/** ボタンの処理を実行し、失敗したら画面に理由を出す。action には「中断されたか」を返す関数を渡す */
async function run(action) {
  const mine = ++attempt;
  const isStale = () => mine !== attempt;
  setSearchEnabled(false);
  try {
    await action(isStale);
  } catch (error) {
    console.error(error);
    if (!isStale()) {
      const message = error instanceof UserError ? error.message : `うまくいきませんでした: ${error.message}`;
      // 電車の画面で失敗したときは、その場でもう一度押せるように残る
      if ($("train-screen").hidden) goHome(message);
      else showStatus(message);
    }
  } finally {
    if (!isStale()) setSearchEnabled(true);
  }
}

const requireText = (id, message) => {
  const text = $(id).value.trim();
  if (!text) throw new UserError(message);
  return text;
};

async function getProvider() {
  if (provider) return provider;
  if (isDemo) {
    const { createFakeProvider } = await import("./test/fake-provider.js");
    provider = createFakeProvider();
    return provider;
  }
  if (!saved.apiKey) {
    $("settings").open = true;
    throw new UserError("先に「設定」で Google の API キーを保存してください。");
  }
  provider = await createGoogleProvider(saved.apiKey);
  return provider;
}

// ---- 電車 ----

function openTransit(sort) {
  window.open(yahooTransitUrl({
    from: $("station").value, to: yahooPlace(destination), sort, date: new Date(),
  }), "_blank", "noopener");
}

/** 電車の画面を出す。候補を取れればそのまま並べ、取れなければ Yahoo!で調べるボタンを出す */
async function showTrainScreen(position, isStale) {
  const routes = await findRoutes(position);
  if (isStale()) return;
  if (routes.length === 0) await prepareYahoo(position, isStale);
  if (isStale()) return;
  $("routes").replaceChildren(...routes.map(routeCard));
  $("yahoo").hidden = routes.length > 0;
  $("routes-note").hidden = routes.length === 0;
  // 候補は時刻表ではなく平均の所要時間なので、終電の後でも出てしまう
  const hour = new Date().getHours();
  $("late-note").hidden = hour >= 5 && hour < 22;
  $("ask-yahoo").hidden = false;
  $("ask-yahoo").onclick = () => run(async (isAskStale) => {
    await prepareYahoo(position, isAskStale);
    if (isAskStale()) return;
    $("yahoo").hidden = false;
    $("ask-yahoo").hidden = true;
    showStatus("");
  });
  $("train-title").textContent = `${destination.name} まで電車で行く`;
  $("transit-map").href = googleTransitUrl(destination.location);
  showScreen("train-screen");
}

async function findRoutes(position) {
  if (!provider.transitRoutes) return [];
  showStatus("電車を調べています…");
  try {
    return pickTwo(parseRoutes(await provider.transitRoutes(position, destination.location)));
  } catch (error) {
    console.error(error);
    return [];
  }
}

const row = (className, ...children) => el("li", { className }, ...children);
const small = (textContent) => el("small", { textContent });

function legRows(leg, i, legs) {
  if (leg.kind === "walk") return [row("walk", `歩く 約${leg.minutes}分`)];
  return [
    ...(legs[i - 1]?.staysOn ? [] : [
      row("station", el("b", { textContent: leg.from }), ...(leg.entrance ? [small(`入口: ${leg.entrance}`)] : [])),
    ]),
    row("train", el("b", { textContent: leg.line }),
      ...(leg.bound ? [small(`${leg.bound}方面`)] : []),
      ...(leg.car ? [small(`乗る車両: ${leg.car}`)] : []),
      small(`約${leg.minutes}分乗る`),
      ...leg.stops.map((stop) => small(`　${stop.name}に着いたら、あと約${stop.remaining}分`))),
    leg.staysOn ? row("station", el("b", { textContent: `${leg.to}では降りない（そのまま乗る）` })) :
      row("station", el("b", { textContent: `${leg.to}で降りる` }),...(leg.exit ? [el("strong", { textContent: `出口: ${leg.exit}` })] : [])),
  ];
}

const routeCard = ({ label, route }) => el("article", { className: "route" },
  el("h3", {}, el("span", { textContent: label }), ` 約${route.minutes}分`),
  el("p", { textContent: [
    route.fare === undefined ? "運賃は不明" : `${route.fare.toLocaleString()}円${route.hasUnknownFee ? "＋特急料金など" : ""}`,
    route.transfers === 0 ? "乗り換えなし" : `乗り換え${route.transfers}回`,
  ].join("・") }),
  el("ol", {}, ...route.legs.flatMap(legRows)));

async function prepareYahoo(position, isStale) {
  showStatus("近くの駅を探しています…");
  const stations = await provider.nearbyStations({ lat: position.lat, lng: position.lng });
  if (isStale()) return;
  if (stations.length === 0) throw new UserError("近くに駅が見つかりません。駅の近くでもう一度押してください。");
  const names = [...new Set(stations.map((s) => s.name))].slice(0, MAX_STATIONS); // 同じ駅が路線ごとに並ぶことがある
  $("station").replaceChildren(...names.map((name) => el("option", { textContent: name })));
  $("station-check").hidden = position.accuracy <= STATION_SURE_M;
}

// ---- 場所を選ぶ ----

/** 候補が複数あればユーザーに選んでもらう。中断されたら null */
async function choosePlace(text, isStale) {
  const places = await (await getProvider()).searchPlaces(text);
  if (isStale()) return null;
  if (places.length === 0) throw new UserError(`「${text}」が見つかりません。別の言い方で試してください。`);
  if (places.length === 1) return places[0];

  showScreen("choose-screen");
  const chosen = await new Promise((resolve) => {
    cancelChoice = () => resolve(null);
    $("candidates").replaceChildren(...places.map((place) =>
      el("button", { type: "button", className: "candidate", onclick: () => resolve(place) },
        place.name, el("small", { textContent: place.address }))));
  });
  $("candidates").replaceChildren();
  return chosen;
}

/**
 * 測位は最初の数秒ぶれやすいので、誤差が enough m 以下になるまで最大 10 秒待って一番良い値を使う。
 * それでも誤差が limit m を超えるなら断る。
 */
const currentPosition = ({ enough, limit }) => new Promise((resolve, reject) => {
  let best;
  const finish = (error) => {
    navigator.geolocation.clearWatch(id);
    clearTimeout(timer);
    if (best?.accuracy <= limit) return resolve(best);
    if (error?.code === 1) {
      return reject(new UserError("位置情報が許可されていません。ブラウザの設定で、このページの位置情報を許可してください。"));
    }
    const reason = best ? `現在地が約${Math.round(best.accuracy)}mずれています。` : "現在地が取れませんでした。";
    reject(new UserError(`${reason}空が見える場所に出て、もう一度押してください。`));
  };
  const id = navigator.geolocation.watchPosition(({ coords }) => {
    if (!best || coords.accuracy < best.accuracy) {
      best = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
    }
    if (best.accuracy <= enough) finish();
  }, (error) => { if (error.code === 1) finish(error); }, { enableHighAccuracy: true, maximumAge: 0 });
  const timer = setTimeout(finish, 10000);
});

// ---- 徒歩の案内 ----

/** 行き先を決め、遠ければ電車の画面、近ければ徒歩の案内を出す */
async function go(isStale) {
  const text = requireText("destination", "行き先を入れてください。");
  save({ destination: text });

  showStatus("場所を探しています…");
  const chosen = await choosePlace(text, isStale);
  if (isStale()) return;
  destination = chosen;

  showStatus("現在地を確認しています…");
  // 遠い近いと最寄り駅が分かればよいので、家の中の粗い測位でも受け付ける
  const position = await currentPosition({ enough: 100, limit: 1000 });
  if (isStale()) return;
  if (distanceMeters(position, destination.location) > WALKABLE_M) await showTrainScreen(position, isStale);
  else await startWalk(isStale);
}

async function startWalk(isStale) {
  showStatus("現在地を確認しています…");
  const { lat, lng } = await currentPosition({ enough: GPS_GOOD_M, limit: GPS_USABLE_M });
  if (isStale()) return;

  showStatus("道を調べています…");
  const route = await provider.walkingRoute({ lat, lng }, destination.location);
  if (isStale()) return;
  const cards = route ? buildCards(route.steps, destination.location) : [];
  if (cards.length === 0) throw new UserError("歩ける道が見つかりませんでした。");

  trip = { cards, index: 0 };
  $("summary").textContent = `今いる場所 → ${destination.name}（${route.distance}m・約${route.minutes}分）`;
  $("warnings").replaceChildren(...route.warnings.map((w) => el("li", { textContent: w })));
  $("live-view").href = googleWalkUrl(destination.location);
  showScreen("guide-screen");
  showMap(route);
  startSensors();
  renderCard();
}

/** 地図が出せなくても、写真と言葉の案内は続ける */
function showMap(route) {
  const container = el("div", { className: "map-canvas" });
  $("map").replaceChildren(container);
  try {
    trip.map = provider.createRouteMap(container, {
      path: route.steps.flatMap((s) => s.path),
      corners: trip.cards.map((c) => c.point),
    });
  } catch (error) {
    console.error(error);
    container.textContent = "地図を表示できませんでした。";
  }
}

const cardTitle = (card) => ({
  start: `この向きに歩き始める（${card.isLastLeg ? "目的地" : "次の角"}まで約${card.nextDistance}m）`,
  turn: `約${card.walkDistance}m歩いて、角を${turnLabel(card.turn)}`,
  arrive: `約${card.walkDistance}m歩くと到着`,
})[card.kind];

/** カードごとに見せる写真。1 枚目が「目印」、2 枚目が「合っているかの確認」 */
function photosFor(card, photo) {
  if (card.kind === "start") return [
    { heading: card.outBearing, caption: "○ この景色に向かって歩く", className: "good" },
    { heading: card.outBearing + 180, caption: "× この景色が前にあれば逆向き", className: "bad" },
  ];
  if (card.kind === "turn") return [
    { heading: card.inBearing, caption: `この景色が見えたら${turnLabel(card.turn)}`, className: "" },
    { heading: card.outBearing, caption: "○ 曲がったあと、正面に見える景色", className: "good" },
  ];
  return [{ heading: photo ? bearing(photo.position, card.point) : 0, caption: "目的地はこのあたり", className: "good" }];
}

function photoFigure(photo, { heading: direction, caption, className }) {
  const age = photo.date
    ? `${photo.date.replace("-", "年")}月撮影${isOldPhoto(photo.date) ? "（古い写真。店より建物の形や道幅で見比べて）" : ""}`
    : "撮影時期は不明";
  const image = el("img", { alt: caption, src: provider.photoUrl(photo, (direction + 360) % 360) });
  image.onerror = () => image.replaceWith(el("p", { className: "note", textContent: "写真を読み込めませんでした。" }));
  return el("figure", { className }, image,
    el("figcaption", {}, caption, el("small", { textContent: `${age} ${photo.copyright ?? ""}` })));
}

async function renderCard() {
  const { cards, index } = trip;
  const card = cards[index];
  trip.closest = Infinity;
  trip.arrival = NOT_ARRIVED;
  $("away").hidden = true;
  $("progress").textContent = `${index + 1} / ${cards.length}`;
  $("previous").disabled = index === 0;
  $("next").hidden = card.kind === "arrive";
  $("next").textContent = card.kind === "start" ? "歩き始めた" : "曲がった";

  const photoArea = el("div", {}, "写真を探しています…");
  $("photos").replaceChildren(photoArea);
  $("card").replaceChildren(
    el("h2", { textContent: cardTitle(card) }),
    ...card.notes.map((note) => el("p", { className: "note", textContent: `途中: ${note}` })),
  );
  trip.map?.setPhoto(null);
  trip.map?.focus(index);
  window.scrollTo(0, 0);
  updateLive();

  try {
    const photo = await provider.findPhoto(card.point);
    if (trip?.cards !== cards || trip.index !== index) return; // 待つ間に別のカードへ進んだ
    const photos = photosFor(card, photo);
    trip.map?.setPhoto(photo, photos.map((p) => p.heading));
    const gap = photo ? Math.round(distanceMeters(photo.position, card.point)) : 0;
    photoArea.replaceChildren(...(photo
      ? [...(gap > PHOTO_FAR_M ? [el("p", { className: "note", textContent: `約${gap}m離れた場所から撮った写真です。見え方が少し違います。` })] : []),
        ...photos.map((p, i) => photoFigure(photo, { ...p, caption: `写真${i + 1} ${p.caption}` })),
        el("a", { href: streetViewUrl(card.point, (photos[0].heading + 360) % 360, photo.pano), target: "_blank", rel: "noopener", textContent: "ストリートビューでぐるっと見る" })]
      : [el("p", { className: "note", textContent: "この場所の写真はありません。距離と左右を頼りに進んでください。" })]));
  } catch (error) {
    console.error(error);
    photoArea.replaceChildren(el("p", { className: "note", textContent: "写真を読み込めませんでした。電波を確認してください。" }));
  }
}

// ---- 現在地と向き ----

function onOrientation(event) {
  if (event.alpha === null) return;
  heading = headingFromOrientation(event);
  updateLive();
}

function startSensors() {
  stopSensors();
  window.addEventListener("deviceorientationabsolute", onOrientation);
  watchId = navigator.geolocation.watchPosition(
    ({ coords }) => {
      position = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, receivedAt: Date.now() };
      trackProgress();
      updateLive();
      updateMapPosition();
    },
    (error) => console.warn("現在地を更新できません", error.message),
    { enableHighAccuracy: true, maximumAge: 2000 },
  );
  // 測位が止まると通知自体が来ないので、古くなったことは定期的に見に行く
  liveTimer = setInterval(() => { updateLive(); updateMapPosition(); }, 3000);
}

function stopSensors() {
  window.removeEventListener("deviceorientationabsolute", onOrientation);
  if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
  clearInterval(liveTimer);
  watchId = undefined;
  position = undefined;
  heading = undefined;
}

/** 測位のたびに、目標へ近づいているか・着いたかを記録する */
function trackProgress() {
  if (!trip || position.accuracy > GPS_USABLE_M) return; // 大きくずれた測位で誤判定しない
  const { remaining, offset } = locateOnPath(trip.cards[trip.index].walkPath, position);
  const total = remaining + offset;
  trip.closest = Math.min(trip.closest, total);
  trip.arrival = nextArrival(trip.arrival, { remaining, offset, accuracy: position.accuracy });
  $("away").hidden = !isMovingAway(trip.closest, total, position.accuracy);
}

const nearMessage = (card) => ({
  start: "「歩き始めた」を押してください",
  turn: `この角を${turnLabel(card.turn)}。曲がったら「曲がった」を押す`,
  arrive: "目的地のすぐ近くです。写真と見比べてください",
})[card.kind];

const isPositionReliable = () =>
  position && Date.now() - position.receivedAt <= GPS_STALE_MS && position.accuracy <= GPS_USABLE_M;

/** 地図の青い丸を動かす。失敗しても、文と矢印の案内は続ける */
function updateMapPosition() {
  try {
    trip?.map?.setPosition(isPositionReliable() ? position : null);
  } catch (error) {
    console.error(error);
  }
}

/** 矢印（無ければ null）と文を決める */
function liveGuide(card) {
  if (!position) return { text: "現在地を確認中…" };
  if (Date.now() - position.receivedAt > GPS_STALE_MS) {
    return { text: "現在地が更新されていません。写真で確認してください" };
  }
  if (position.accuracy > GPS_USABLE_M) {
    return { text: `現在地が約${Math.round(position.accuracy)}mずれている可能性があります。写真で確認してください` };
  }
  const goal = card.kind === "arrive" || (card.kind === "start" && card.isLastLeg) ? "目的地" : "次の角";
  if (trip.arrival.state === "at") return { text: nearMessage(card) };
  if (trip.arrival.state === "maybe") {
    return { text: `${goal}が近いかもしれません。写真と同じ景色か確認してください` };
  }

  const { remaining, ahead } = locateOnPath(card.walkPath, position);
  const lines = [`${goal}まで約${Math.round(remaining / 5) * 5}m`];
  if (position.accuracy > GPS_GOOD_M) lines.push(`※現在地が約${Math.round(position.accuracy)}mずれている可能性`);

  const isPortrait = (screen.orientation?.angle ?? 0) === 0;
  if (heading === undefined || !isPortrait) {
    lines.push(isPortrait ? "向きは写真で確認してください" : "縦に持つと矢印が出ます");
    return { text: lines.join("\n") };
  }
  const diff = angleDiff(heading, bearing(position, ahead));
  return { diff, text: [relativeDirection(diff), ...lines, "矢印と写真が違うときは写真を優先"].join("\n") };
}

function updateLive() {
  if (!trip) return;
  const { diff, text } = liveGuide(trip.cards[trip.index]);
  $("arrow").style.display = diff === undefined ? "none" : "";
  if (diff !== undefined) $("arrow").style.transform = `rotate(${diff}deg)`;
  if ($("live-text").textContent !== text) $("live-text").textContent = text;
}

// ---- 画面の準備 ----

const move = (step) => { trip.index += step; renderCard(); };

$("destination").value = saved.destination ?? "";
$("api-key").value = saved.apiKey ?? "";

$("go").onclick = () => run(go);
$("destination").onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing && !$("go").disabled) run(go); };
document.querySelectorAll("[data-sort]").forEach((button) => {
  button.onclick = () => openTransit(button.dataset.sort);
});
$("walk").onclick = () => run(startWalk);
$("map-card").onclick = () => trip.map?.focus(trip.index);
$("map-all").onclick = () => trip.map?.showAll();
$("save-key").onclick = () => {
  save({ apiKey: $("api-key").value.trim() });
  location.reload(); // Google の読み込みはページごとに 1 回なので、新しいキーで開き直す
};
$("previous").onclick = () => move(-1);
$("next").onclick = () => move(1);
document.querySelectorAll(".back").forEach((button) => { button.onclick = () => goHome(); });
window.addEventListener("popstate", resetToHome);
history.replaceState(null, "");
window.addEventListener("maps-auth-failure", () => {
  $("settings").open = true;
  goHome("API キーが使えません。キーの値と、制限の設定（使うサイトと API）を確認してください。");
});
