// 测试页专用：让脚本的 Capture 走注入的真实数据，
// 而不是去这个页面的 DOM 里找（这个页面没有 X 的结构）。
(function () {
  try {
    if (typeof window.__APA_FIXTURE === 'undefined') {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', './fixture.js', false);
      xhr.send(null);
      (0, eval)(xhr.responseText);
    }
  } catch (e) {
    return 'fixture load failed: ' + e.message;
  }
  if (typeof window.__APA_FIXTURE === 'undefined') {
    return 'no fixture';
  }
  const fx = window.__APA_FIXTURE;
  const fake = {
    platform: fx.platform,
    currentAccount: function () { return fx.account; },
    browserState: function () { return fx.browserState; },
    parse: function () {
      return {
        post: fx.post,
        comments: fx.comments,
        focus: fx.focus,
        context: fx.context,
        isConversation: fx.isConversation !== false
      };
    }
  };
  window.__APA_FAKE_ADAPTER = fake;
  return 'hook ready';
})();
