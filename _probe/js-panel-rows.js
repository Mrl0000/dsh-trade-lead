(function(){
  var rows = [...document.querySelectorAll('.conditionPanel .el-form-item')].map(function(f, i){
    var lab = f.querySelector('.el-form-item__label');
    var kind = f.querySelector('.el-range-editor') ? 'range'
             : (f.querySelector('.el-select') ? 'select' : '-');
    var req = (f.className || '').indexOf('is-required') >= 0;
    return {i: i, label: lab ? lab.innerText.replace(/\s+/g, '').slice(0, 20) : '', kind: kind, required: req};
  });
  return JSON.stringify(rows);
})()
