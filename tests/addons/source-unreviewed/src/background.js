browser.action.onClicked.addListener(async () => {
  await browser.action.setBadgeText({ text: "0" });
});
