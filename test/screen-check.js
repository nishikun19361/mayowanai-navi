// 画面の通し確認（偽データ）。Playwright の run_code に渡して使う。
// 事前に、プロジェクト直下で python -m http.server 8765 を起動しておく。
async (page) => {
  const url = "http://127.0.0.1:8765/index.html?demo=1";
  const context = page.context();
  const results = [];
  const check = (name, ok, detail = "") => results.push(`${ok ? "OK" : "NG"} ${name} ${ok ? "" : detail}`);
  const text = (selector) => page.locator(selector).innerText();
  const setPosition = async (x, y, accuracy = 8) => {
    await context.setGeolocation({ latitude: 35.7 + y / 111195, longitude: 139.77 + x / 90300, accuracy });
    await page.waitForTimeout(400);
  };
  const face = (alpha) => page.evaluate((a) => window.dispatchEvent(
    new DeviceOrientationEvent("deviceorientationabsolute", { alpha: a, beta: 45, gamma: 0, absolute: true })), alpha);
  const chooseFirst = () => page.click(".candidate >> nth=0");

  await page.setViewportSize({ width: 412, height: 915 });
  await context.grantPermissions(["geolocation"], { origin: "http://127.0.0.1:8765" });
  await setPosition(0, -20000);
  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  check("最初の入力は行き先だけ", (await page.locator("#search-screen input:visible, #search-screen select:visible").count()) === 1);

  await page.click("#go");
  check("行き先が空なら案内する", (await text("#status")).includes("行き先を入れて"));

  await page.fill("#destination", "存在しない場所");
  await page.click("#go");
  await page.waitForTimeout(200);
  check("見つからない場合の説明", (await text("#status")).includes("見つかりません"));

  await page.fill("#destination", "美術館");
  await page.click("#go");
  await page.click("#choose-screen .back");
  check("候補画面から戻れる", await page.isVisible("#search-screen"));

  // 遠いとき: 電車の画面 → 駅を出てから徒歩
  await page.click("#go");
  await chooseFirst();
  await page.waitForSelector("#train-screen:not([hidden])");
  check("遠ければ電車の画面", (await text("#train-title")).includes("美術館"));
  check("何も押さなくても候補が 2 つ並ぶ", (await page.locator(".route").count()) === 2 && !(await page.isVisible("#yahoo")));
  const [best, other] = await page.locator(".route").allInnerTexts();
  check("おすすめは 5 分差で安い方", /おすすめ.*約53分/.test(best) && best.includes("540円"), best);
  check("もう 1 つはもっと安いもの", /もっと安い.*約70分/.test(other) && other.includes("420円"), other);
  check("乗る車両・出口・あと何分", ["乗る車両: 中", "出口: 2番出口", "あと約"].every((t) => best.includes(t)), best);
  await setPosition(0, 0, 200);
  await page.click("#walk");
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("200m"), null, { timeout: 15000 });
  check("位置が大きくずれていたら歩き始めず、電車の画面に残る", (await page.isVisible("#train-screen")) && (await page.isEnabled("#walk")));
  await setPosition(0, 0);
  await page.click("#walk");
  await page.waitForSelector("#guide-screen figure");
  check("行き先を入れ直さずに徒歩へ進める", (await text("#summary")).includes("美術館"));

  check("出発カードに正しい向きと逆向きの写真", (await page.locator("figure").count()) === 2 && (await text("#photos")).includes("逆向き"));
  check("古い写真の注意", (await text("#photos")).includes("古い写真"));
  check("地図に角 3 つと目的地、写真の向き 2 つ", (await page.locator("#map .pin:not(.here)").count()) === 4 && (await page.locator("#map .ray").count()) === 2);
  check("地図の今の角は 1", (await text("#map .current")) === "1");

  await setPosition(0, 1);
  check("地図に現在地", (await page.locator("#map .here").count()) === 1);
  await face(0);
  check("北を向くと前へ", (await text("#live-text")).includes("このまま前へ"), await text("#live-text"));
  await face(180);
  check("南を向くと振り向け", (await text("#live-text")).includes("うしろ"), await text("#live-text"));

  await page.click("#next");
  await page.waitForSelector("#guide-screen figure");
  check("次は右折・階段の注意つき", /180m歩いて、角を右/.test(await text("#card")) && (await text("#card")).includes("階段"), await text("#card"));
  check("地図の今の角は 2", (await text("#map .current")) === "2");
  await setPosition(0, 60);
  check("近づいている間は警告なし", !(await page.isVisible("#away")));
  await setPosition(0, 178);
  await setPosition(0, 179);
  check("角に着いたら矢印を消して曲がる指示", (await text("#live-text")).includes("この角を右") && !(await page.isVisible("#arrow")), await text("#live-text"));
  await setPosition(30, 180);
  check("曲がった直後に振り向けと言わない", !(await text("#live-text")).includes("うしろ"));
  await page.click("#previous");
  await page.click("#next");
  await setPosition(0, 60);
  await setPosition(0, -10);
  check("逆走で警告", await page.isVisible("#away"));
  await setPosition(0, 100, 60);
  check("位置ずれの注意", (await text("#live-text")).includes("ずれている可能性"));
  check("位置があやしいときは地図の青い丸を消す", (await page.locator("#map .here").count()) === 0);

  await page.click("#next");
  await page.waitForTimeout(200);
  check("写真が無い場所の説明", (await text("#photos")).includes("写真はありません") && (await page.locator("#map .ray").count()) === 0);
  await page.click("#next");
  await page.waitForTimeout(200);
  check("到着カード", (await text("#card")).includes("到着") && !(await page.isVisible("#next")));
  await page.goBack();
  check("スマホの戻るで検索画面へ", await page.isVisible("#search-screen"));

  // 直通運転の途中駅では降ろさない。候補が出ていても Yahoo!で終電・バスを確認できる
  await page.route("**/fake-transit.js", async (r) => {
    const body = await (await r.fetch()).text();
    await r.fulfill({ contentType: "text/javascript", body: `${body}\nfor (const s of fakeTransitResponse.items[1].sections) delete s.next_transit;` });
  });
  await setPosition(0, -20000);
  await page.reload();
  await page.click("#go");
  await chooseFirst();
  await page.waitForSelector(".route");
  const through = await page.locator(".route").first().innerText();
  check("直通の途中駅では降ろさない", through.includes("北見本では降りない") && !through.includes("北見本で降りる") && through.includes("美術館前で降りる"), through);
  await page.click("#ask-yahoo");
  await page.waitForSelector("#yahoo:not([hidden]) #station option", { state: "attached" });
  check("候補を残したまま Yahoo!でも確認できる", (await page.locator(".route").count()) === 2 && !(await page.isVisible("#ask-yahoo")));
  await page.unroute("**/fake-transit.js");

  // 電車の候補が取れないとき: Yahoo!で調べるボタンに切り替わる
  await page.route("**/fake-transit.js", (r) => r.fulfill({ contentType: "text/javascript", body: "export const fakeTransitResponse = {};" }));
  await setPosition(0, -20000);
  await page.reload();
  await page.click("#go");
  await chooseFirst();
  await page.waitForSelector("#yahoo:not([hidden]) #station option", { state: "attached" });
  check("同じ駅は 1 つにまとめる", (await page.locator("#station option").count()) === 2);
  for (const [sort, s] of [["fast", 0], ["cheap", 1]]) {
    const [popup] = await Promise.all([context.waitForEvent("page"), page.click(`[data-sort="${sort}"]`)]);
    const query = new URL(popup.url()).searchParams;
    check(`Yahoo!に、選んだ場所の住所を渡す（${sort}）`, query.get("s") === String(s) && query.get("from") === "見本駅" && query.get("to") === "見本県見本市 1-1", popup.url());
    await popup.close();
  }
  await page.unroute("**/fake-transit.js");
  await page.reload();

  // 測位中に戻ると、あとから別の画面に切り替わらない
  await setPosition(0, 0, 200);
  await page.click("#go");
  await chooseFirst();
  await page.click("#choose-screen .back");
  await setPosition(0, 0);
  await page.waitForTimeout(1000);
  check("測位中の中断が効く", (await page.isVisible("#search-screen")) && (await page.isEnabled("#go")));

  await page.goto(url.replace("?demo=1", ""));
  await page.click("#go");
  check("キー未設定の案内", (await text("#status")).includes("API キーを保存"));

  await page.goto(url.replace("index.html?demo=1", "shikumi.html"));
  check("流れの図に横はみ出しなし", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // 近いとき: すぐ徒歩。最後に、見た目の確認用の画面で止める
  await page.goto(url);
  await page.click("#go");
  await chooseFirst();
  await page.waitForSelector("#guide-screen figure");
  await setPosition(0, 1);
  await face(40);
  check("近ければすぐ徒歩・横はみ出しなし", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  return results.join("\n");
}
