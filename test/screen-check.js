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

  await page.setViewportSize({ width: 412, height: 915 });
  await context.grantPermissions(["geolocation"], { origin: "http://127.0.0.1:8765" });
  await setPosition(0, 0);
  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await page.click("#walk-here");
  check("行き先が空なら案内する", (await text("#status")).includes("行き先を入れて"));

  await page.fill("#destination", "存在しない場所");
  await page.click("#walk-here");
  await page.waitForTimeout(200);
  check("見つからない場合の説明", (await text("#status")).includes("見つかりません"));

  await page.fill("#destination", "美術館");
  await page.fill("#from", "横浜");
  const [popup] = await Promise.all([context.waitForEvent("page"), page.click('[data-sort="easy"]')]);
  check("Yahoo!が楽な順で開く", /transit\.yahoo\.co\.jp.*s=2/.test(popup.url()), popup.url());
  await popup.close();

  await page.click("#walk-here");
  await page.click("#choose-screen .back");
  check("候補画面から戻れる", await page.isVisible("#search-screen"));

  await page.click("#walk-here");
  await page.click(".candidate >> nth=0");
  await page.waitForSelector("#guide-screen figure");
  check("出発カードに正しい向きと逆向きの写真", (await page.locator("figure").count()) === 2 && (await text("#card")).includes("逆向き"));
  check("古い写真の注意", (await text("#card")).includes("古い写真"));

  await setPosition(0, 1);
  await face(0);
  check("北を向くと前へ", (await text("#live-text")).includes("このまま前へ"), await text("#live-text"));
  await face(180);
  check("南を向くと振り向け", (await text("#live-text")).includes("うしろ"), await text("#live-text"));

  await page.click("#next");
  await page.waitForSelector("#guide-screen figure");
  check("次は右折・階段の注意つき", /180m歩いて、角を右/.test(await text("#card")) && (await text("#card")).includes("階段"), await text("#card"));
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

  await page.click("#next");
  await page.waitForTimeout(200);
  check("写真が無い場所の説明", (await text("#card")).includes("写真はありません"));
  await page.click("#next");
  await page.waitForTimeout(200);
  check("到着カード", (await text("#card")).includes("到着") && !(await page.isVisible("#next")));

  await page.goBack();
  check("スマホの戻るで検索画面へ", await page.isVisible("#search-screen"));
  await page.click("summary >> nth=0");
  await page.fill("#exit", "見本駅 2番出口");
  await page.click("#walk-exit");
  await page.click(".candidate >> nth=0");
  await page.waitForFunction(() => document.querySelector("#choose-title").textContent.includes("出口"));
  await page.click(".candidate >> nth=0");
  await page.waitForSelector("#guide-screen figure");
  check("予習では現在地の矢印を出さない", !(await page.isVisible("#live")));
  check("横はみ出しなし", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // 現在地の精度が悪いとき（10 秒待って断る）
  await page.click("#guide-screen .back");
  await setPosition(0, 0, 200);
  await page.click("#walk-here");
  await page.click(".candidate >> nth=0");
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("200m"), null, { timeout: 15000 });
  check("位置が大きくずれていたら始めない", await page.isVisible("#search-screen"));

  // 測位中に戻ると、あとから案内画面に切り替わらない
  await page.click("#walk-here");
  await page.click(".candidate >> nth=0");
  await page.click("#choose-screen .back");
  await setPosition(0, 0);
  await page.waitForTimeout(1500);
  check("測位中の中断が効く", (await page.isVisible("#search-screen")) && (await page.isEnabled("#walk-here")));

  // キーが無い通常モード
  await page.goto(url.replace("?demo=1", ""));
  await page.click("#walk-here");
  check("キー未設定の案内", (await text("#status")).includes("API キーを保存"));

  // 最後に、見た目の確認用の画面で止める
  await setPosition(0, 0);
  await page.goto(url);
  await page.click("#walk-here");
  await page.click(".candidate >> nth=0");
  await page.waitForSelector("#guide-screen figure");
  await setPosition(0, 1);
  await face(40);
  return results.join("\n");
}
