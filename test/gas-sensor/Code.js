// GAS の Web アプリの中で、現在地と方角センサーが使えるかを実機で確かめるためのページ
function doGet() {
  return HtmlService.createHtmlOutputFromFile("index")
    .setTitle("センサー確認")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}
