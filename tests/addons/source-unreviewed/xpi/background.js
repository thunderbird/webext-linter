// Built by build.js from the source.
browser.action.onClicked.addListener(async () => {
  await browser.action.setBadgeText({ text: "0" });
});
