(function(){
  var cands = [...document.querySelectorAll('.el-dialog')].filter(function(d){
    var r = d.getBoundingClientRect();
    return r.width > 100 && getComputedStyle(d).display !== 'none';
  });
  if (!cands.length) {
    var wraps = [...document.querySelectorAll('.el-dialog__wrapper')].filter(function(w){
      return getComputedStyle(w).display !== 'none';
    });
    return JSON.stringify({found: false, visibleWrappers: wraps.length});
  }
  var d = cands[0], dr = d.getBoundingClientRect();
  var btns = [...d.querySelectorAll('button')].map(function(b){
    var r = b.getBoundingClientRect();
    var p = b.parentElement;
    return {
      id: b.id || '',
      cls: (typeof b.className === 'string' ? b.className : ''),
      txt: (b.innerText || '').trim().slice(0, 8),
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width),
      parentCls: p && typeof p.className === 'string' ? p.className : ''
    };
  }).filter(function(b){ return b.w > 0; });
  var titleEl = d.querySelector('.el-dialog__title');
  return JSON.stringify({
    found: true,
    rect: {x: Math.round(dr.x), y: Math.round(dr.y), w: Math.round(dr.width), h: Math.round(dr.height)},
    title: titleEl ? titleEl.innerText.trim() : '',
    tabs: [...d.querySelectorAll('.el-tabs__item')].map(function(t){ return (t.innerText || '').trim(); }),
    countryCount: d.querySelectorAll('label.el-checkbox.country').length,
    buttons: btns
  });
})()
