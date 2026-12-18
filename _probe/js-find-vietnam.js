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
  var hits = [];
  for (var c = 0; c < labs.length; c++) {
    var txt = (labs[c].innerText || '').trim();
    all.push(txt);
    if (txt.indexOf('越南') >= 0) {
      var r2 = labs[c].getBoundingClientRect();
      hits.push({
        idx: c,
        txt: txt,
        checked: (labs[c].className || '').indexOf('is-checked') >= 0,
        visible: r2.width > 0,
        y: Math.round(r2.y)
      });
    }
  }
  return JSON.stringify({
    ok: true,
    totalLabels: labs.length,
    vietnamHits: hits,
    sampleAroundAsia: all.filter(function(t){ return /亚洲|中国|印度|泰国|马来西亚/.test(t); }).slice(0, 12)
  });
})()
