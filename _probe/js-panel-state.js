(function(){
  var p = document.querySelector('.conditionPanel');
  var out = {};
  if (p) {
    var r = p.getBoundingClientRect();
    out.panel = {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), cls: p.className};
  } else {
    out.panel = null;
  }
  var b = document.querySelector('.showConBtn');
  if (b) {
    var br = b.getBoundingClientRect();
    out.showBtn = {x: Math.round(br.x), y: Math.round(br.y), w: Math.round(br.width), h: Math.round(br.height)};
  } else {
    out.showBtn = null;
  }
  return JSON.stringify(out);
})()
