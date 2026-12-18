(function(){
  function findDialog() {
    var list = document.querySelectorAll('.el-dialog');
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (r.width > 100 && getComputedStyle(list[i]).display !== 'none') return list[i];
    }
    return null;
  }
  function activePane(dlg) {
    var panes = dlg.querySelectorAll('.el-tab-pane');
    for (var p = 0; p < panes.length; p++) {
      if (getComputedStyle(panes[p]).display !== 'none') return panes[p];
    }
    return null;
  }

  var dlg = findDialog();
  if (!dlg) return JSON.stringify({ok:false, reason:'NO_DIALOG'});
  var pane = activePane(dlg);
  if (!pane) return JSON.stringify({ok:false, reason:'NO_ACTIVE_PANE'});

  var labs = pane.querySelectorAll('label.el-checkbox.country');
  var target = null, targetIdx = -1;
  for (var c = 0; c < labs.length; c++) {
    if ((labs[c].innerText || '').trim() === '\u8d8a\u5357') { target = labs[c]; targetIdx = c; break; }
  }
  if (!target) return JSON.stringify({ok:false, reason:'NO_VIETNAM'});

  var r = target.getBoundingClientRect();

  // 安全地回溯祖先链
  var chain = [];
  var el = target;
  for (var d = 0; d < 5 && el; d++) {
    var parent = el.parentElement;
    var pos = -1;
    var sibCount = -1;
    if (parent) {
      var ch = parent.children;
      if (ch) {
        sibCount = ch.length;
        for (var s = 0; s < ch.length; s++) { if (ch[s] === el) { pos = s + 1; break; } }
      }
    }
    chain.push({
      tag: el.tagName,
      cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
      id: el.id || '',
      nthChild: pos,
      siblings: sibCount
    });
    el = parent;
  }

  return JSON.stringify({
    ok: true,
    targetIdx: targetIdx,
    rect: {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)},
    visible: r.width > 0 && r.height > 0,
    chain: chain
  });
})()
