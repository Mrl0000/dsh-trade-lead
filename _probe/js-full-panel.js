(function(){
  // 一次性探测：日期控件、海关编码控件、两个确定按钮的真实结构
  function txt(el) { return el ? ((el.innerText || '').trim()) : ''; }
  function rect(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)};
  }

  var panel = document.querySelector('.conditionPanel');
  if (!panel) return JSON.stringify({ok: false, reason: 'NO_PANEL'});

  var out = {ok: true};

  // ---- 1. 字段行（按 label 定位，不背行号）----
  var rows = panel.querySelectorAll('.el-form-item');
  out.rows = [];
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    out.rows.push({i: i, label: txt(lab).replace(/\s+/g, '')});
  }

  // ---- 2. 日期范围控件 ----
  var rangeEl = panel.querySelector('.el-range-editor');
  if (rangeEl) {
    var inputs = rangeEl.querySelectorAll('input');
    out.dateRange = {
      found: true,
      rect: rect(rangeEl),
      inputCount: inputs.length,
      inputValues: (function(){
        var v = [];
        for (var k = 0; k < inputs.length; k++) v.push(inputs[k].value || '');
        return v;
      })(),
      inputReadonly: inputs.length > 0 ? inputs[0].readOnly : null,
      cls: (typeof rangeEl.className === 'string' ? rangeEl.className : '')
    };
  } else {
    out.dateRange = {found: false};
  }

  // ---- 3. 海关编码控件（第 5 行）----
  var hsRow = null;
  for (var j = 0; j < rows.length; j++) {
    var l = rows[j].querySelector('.el-form-item__label');
    if (l && txt(l).indexOf('\u6d77\u5173\u7f16\u7801') >= 0) { hsRow = rows[j]; break; }
  }
  if (hsRow) {
    var sel = hsRow.querySelector('.el-select');
    var selInput = hsRow.querySelector('.el-select__input') || hsRow.querySelector('.el-select input');
    var displayInput = hsRow.querySelector('.el-input__inner');
    out.hsCode = {
      found: true,
      hasSelect: !!sel,
      selectInputCls: selInput ? (typeof selInput.className === 'string' ? selInput.className : '') : null,
      selectInputReadonly: selInput ? selInput.readOnly : null,
      displayCls: displayInput ? (typeof displayInput.className === 'string' ? displayInput.className : '') : null,
      displayReadonly: displayInput ? displayInput.readOnly : null,
      existingTags: (function(){
        var t = hsRow.querySelectorAll('.el-tag');
        var v = [];
        for (var m = 0; m < t.length; m++) v.push(txt(t[m]));
        return v;
      })()
    };
  } else {
    out.hsCode = {found: false};
  }

  // ---- 4. 面板 footer 的两个按钮 ----
  var footBtns = panel.querySelectorAll('.conditionPanel-footer button');
  out.panelFooter = [];
  for (var f = 0; f < footBtns.length; f++) {
    out.panelFooter.push({
      id: footBtns[f].id || '',
      cls: (typeof footBtns[f].className === 'string' ? footBtns[f].className : ''),
      txt: txt(footBtns[f])
    });
  }

  // ---- 5. 复原：两个选择器是否指向同一个节点 ----
  var a = document.querySelector('#condition_panel_confirmbut');
  var b = document.querySelector('.conditionPanel-footer .el-button--success');
  out.confirmIdentity = {
    idSelectorHit: !!a,
    classSelectorHit: !!b,
    sameNode: (a && b && a === b),
    bothText: txt(a) + '/' + txt(b)
  };

  return JSON.stringify(out);
})()
