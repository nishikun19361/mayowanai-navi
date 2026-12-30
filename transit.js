// 電車の候補を、画面に出しやすい形に直して 2 つ選ぶ。通信はしないので単体でテストできる。
// 入力は NAVITIME API の route_transit の返答。時刻は時刻表ではなく平均の所要時間から計算された値。

const CLOSE_MINUTES = 5; // この差までなら、早さより安さを優先する
const MAX_STOPS = 3;
// 運賃とは別に特急料金などがかかる乗り物
const EXTRA_FEE_MOVES = new Set(["superexpress_train", "sleeper_ultraexpress", "ultraexpress_train", "express_train", "semiexpress_train"]);

const minutesBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 60000);

/** 途中の駅から、乗車時間に応じて等間隔に最大 3 駅を選び「あと何分」を付ける */
function pickStops(callingAt, arrival) {
  const stops = (Array.isArray(callingAt) ? callingAt : [])
    .filter((s) => s.from_time)
    .map((s) => ({ name: s.name, remaining: minutesBetween(s.from_time, arrival) }))
    .filter((s) => s.remaining > 0);
  const count = Math.min(MAX_STOPS, stops.length);
  return Array.from({ length: count }, (_, i) => stops[Math.floor(((i + 1) * stops.length) / (count + 1))]);
}

function parseRoute({ summary, sections }) {
  const legs = [];
  sections.forEach((section, i) => {
    if (section.type !== "move") return;
    const [from, to] = [sections[i - 1], sections[i + 1]];
    const { transport } = section;
    if (!transport) {
      legs.push({ kind: "walk", minutes: section.time, meters: section.distance });
      return;
    }
    const link = transport.links?.[0];
    legs.push({
      kind: "train",
      line: transport.self_name?.trim() || section.line_name || transport.name,
      // 山手線のような環状線では、行き先より方面（way）の方が案内板と合う
      bound: link?.way || link?.destination?.name,
      // 直通運転で、降りずに次の路線へ入る（乗り換えが要るときだけ next_transit が付く）
      staysOn: Boolean(sections[i + 2]?.transport) && section.next_transit !== true,
      from: from?.name,
      to: to?.name,
      // 出入口は歩く区間と接する駅にだけ意味がある
      entrance: sections[i - 2]?.transport ? undefined : from?.gateway,
      exit: sections[i + 2]?.transport ? undefined : to?.gateway,
      car: transport.getoff,
      // default_extra_fare の料金は合計額に含まれている。無ければ、総額は分からない
      hasUnknownFee: EXTRA_FEE_MOVES.has(section.move) && !transport.fare_detail?.some?.((f) => f.default_extra_fare),
      minutes: section.time,
      stops: pickStops(transport.calling_at, section.to_time),
    });
  });
  const { move } = summary;
  return {
    minutes: move.time,
    transfers: move.transit_count,
    fare: move.reference_fare?.lowest_total_ic ?? move.fare?.unit_48 ?? move.fare?.unit_0,
    hasUnknownFee: legs.some((leg) => leg.hasUnknownFee),
    legs,
  };
}

/** 電車に乗らない候補は除く */
export const parseRoutes = (response) =>
  (response.items ?? []).map(parseRoute).filter((r) => r.legs.some((leg) => leg.kind === "train"));

// 総額が分からないもの（運賃が不明・特急料金が別）を「安い」と扱わない
const fareOf = (route) => (route.hasUnknownFee ? Infinity : route.fare ?? Infinity);
const byFare = (a, b) => fareOf(a) - fareOf(b) || a.transfers - b.transfers || a.minutes - b.minutes;
const byEase = (a, b) => a.transfers - b.transfers || a.minutes - b.minutes;
const sortNumbers = (compare) => (a, b) => compare(a, b) || 0; // Infinity 同士の引き算（NaN）を 0 にする

/**
 * おすすめと、もう 1 つの候補を選ぶ。
 * おすすめ: 一番早い候補から 5 分以内で最も安いもの
 * もう 1 つ: おすすめより安いもの → 乗り換えが少ないもの → 次に早いもの、の順で探す
 */
export function pickTwo(routes) {
  if (routes.length === 0) return [];
  const fastest = Math.min(...routes.map((r) => r.minutes));
  const best = routes.filter((r) => r.minutes <= fastest + CLOSE_MINUTES).sort(sortNumbers(byFare))[0];
  const rest = routes.filter((r) => r !== best);
  const picked = [{ label: "おすすめ", route: best }];

  const cheaper = rest.filter((r) => fareOf(best) !== Infinity && fareOf(r) < fareOf(best)).sort(sortNumbers(byFare))[0];
  const easier = rest.filter((r) => r.transfers < best.transfers).sort(byEase)[0];
  const next = rest.sort((a, b) => a.minutes - b.minutes)[0];
  if (cheaper) picked.push({ label: "もっと安い", route: cheaper });
  else if (easier) picked.push({ label: "乗り換えが少ない", route: easier });
  else if (next) picked.push({ label: "ほかの行き方", route: next });
  return picked;
}
