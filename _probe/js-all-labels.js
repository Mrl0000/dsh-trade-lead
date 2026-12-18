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
  var all = [];
  var vn = [];
  for (var c = 0; c < labs.length; c++) {
    var t = (labs[c].innerText || '').trim();
    all.push(c + ':' + t);
    if (t.indexOf('\u8d8a\u5357') >= 0) { vn.push(c + ':' + t); }
  }
  return JSON.stringify({ok: true, count: labs.length, vietnam: vn, allLabels: all});
})()
