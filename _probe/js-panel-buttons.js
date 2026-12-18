(function(){
  var panel = document.querySelector('.conditionPanel');
  if (!panel) return 'NO_PANEL';
  var out = [];
  [...panel.querySelectorAll('button')].forEach(function(b){
    var r = b.getBoundingClientRect();
    if (r.width <= 0) return;
    var p = b.parentElement;
    out.push({
      id: b.id || '',
      cls: (typeof b.className === 'string' ? b.className : ''),
      txt: (b.innerText || '').trim(),
      y: Math.round(r.y),
      parentCls: p && typeof p.className === 'string' ? p.className : '',
      grandCls: p && p.parentElement && typeof p.parentElement.className === 'string' ? p.parentElement.className : ''
    });
  });
  return JSON.stringify(out);
})()
