(function(){
  var dlg = null;
  var list = document.querySelectorAll('.el-dialog');
  for (var i = 0; i < list.length; i++) {
    var r = list[i].getBoundingClientRect();
    if (r.width > 100 && getComputedStyle(list[i]).display !== 'none') { dlg = list[i]; break; }
  }
  if (!dlg) return JSON.stringify({ok: false, reason: 'NO_DIALOG'});

  var dr = dlg.getBoundingClientRect();

  var tabEls = dlg.querySelectorAll('.el-tabs__item');
  var tabs = [];
  for (var t = 0; t < tabEls.length; t++) {
    tabs.push({
      txt: (tabEls[t].innerText || '').trim(),
      active: (tabEls[t].className || '').indexOf('is-active') >= 0
    });
  }

  var paneEls = dlg.querySelectorAll('.el-tab-pane');
  var activePane = null;
  for (var p = 0; p < paneEls.length; p++) {
    if (getComputedStyle(paneEls[p]).display !== 'none') { activePane = paneEls[p]; break; }
  }

  var countries = [];
  if (activePane) {
    var labs = activePane.querySelectorAll('label.el-checkbox.country');
    for (var c = 0; c < labs.length; c++) {
      countries.push({
        txt: (labs[c].innerText || '').trim(),
        checked: (labs[c].className || '').indexOf('is-checked') >= 0
      });
    }
  }

  var vn = [];
  for (var v = 0; v < countries.length; v++) {
    if (countries[v].txt.indexOf('越南') >= 0) vn.push(countries[v]);
  }

  return JSON.stringify({
    ok: true,
    rect: {x: Math.round(dr.x), y: Math.round(dr.y), w: Math.round(dr.width), h: Math.round(dr.height)},
    tabs: tabs,
    paneCount: paneEls.length,
    hasActivePane: !!activePane,
    countryCount: countries.length,
    vietnamCandidates: vn,
    first8: countries.slice(0, 8)
  });
})()
