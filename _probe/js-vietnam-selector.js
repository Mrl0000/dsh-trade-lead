(function(){
  var dlg = null;
  var list = document.querySelectorAll('.el-dialog');
  for (var i = 0; i < list.length; i++) {
    var r = list[i].getBoundingClientRect();
    if (r.width > 100 && getComputedStyle(list[i]).display !== 'none') { dlg = list[i]; break; }
  }
  if (!dlg) return JSON.stringify({ok: false, reason: 'NO_DIALOG'});

  var paneEls = dlg.querySelectorAll('.el-tab-pane');
  var activePane = null;
  for (var p = 0; p < paneEls.length; p++) {
    if (getComputedStyle(paneEls[p]).display !== 'none') { activePane = paneEls[p]; break; }
  }
  if (!activePane) return JSON.stringify({ok: false, reason: 'NO_ACTIVE_PANE'});

  var labs = activePane.querySelectorAll('label.el-checkbox.country');
  var target = null;
  for (var c = 0; c < labs.length; c++) {
    if ((labs[c].innerText || '').trim() === '\u8d8a\u5357') { target = labs[c]; break; }
  }
  if (!target) return JSON.stringify({ok: false, reason: 'NO_VIETNAM'});

  // 越南 label 在父容器里的位置，用于构造稳定的 nth-child 选择器
  var parent = target.parentElement;
  var siblings = parent.children;
  var pos = -1;
  for (var s = 0; s < siblings.length; s++) { if (siblings[s] === target) { pos = s + 1; break; } }
  var r = target.getBoundingClientRect();

  // 回溯两级，看容器结构，便于构造更稳的路径
  var chain = [];
  var el = target;
  for (var d = 0; d < 4 && el; d++) {
    chain.push({tag: el.tagName, cls: (typeof el.className === 'string' ? el.className : '').slice(0, 50)});
    el = el.parentElement;
  }

  return JSON.stringify({
    ok: true,
    parentTag: parent.tagName,
    parentCls: (typeof parent.className === 'string' ? parent.className : ''),
    parentChildCount: siblings.length,
    nthChildPos: pos,
    visible: r.width > 0 && r.height > 0,
    rect: {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)},
    chain: chain,
    // 可直接用的选择器候选
    selectorNth: 'label.el-checkbox.country:nth-child(' + pos + ')'
  });
})()
