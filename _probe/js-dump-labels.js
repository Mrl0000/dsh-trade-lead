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
  var out = [];
  for (var c = 0; c < Math.min(labs.length, 30); c++) {
    var lab = labs[c];
    var span = lab.querySelector('.el-checkbox__label');
    out.push({
      idx: c,
      innerText: (lab.innerText || '').trim().slice(0, 20),
      labelText: span ? (span.innerText || '').trim().slice(0, 20) : null,
      title: lab.getAttribute('title') || null,
      html: lab.innerHTML.slice(0, 120)
    });
  }
  return JSON.stringify({ok: true, count: labs.length, first30: out});
})()
