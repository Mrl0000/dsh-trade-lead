# 慧思条件面板观察脚本（一次跑完，避免 bsk 会话 5 分钟 idle 回收）
# 目的：
#   1. 确认条件面板展开后是否归位到 x=0
#   2. 读出 11 个字段行的 label（验证「行号不稳定」这条）
#   3. 逐个确认两个【确定】按钮的真实位置、id、class、父容器
$ErrorActionPreference = 'Continue'
$env:BSK_AUTO_START = '0'

function Out-Json($obj) { $obj | ConvertTo-Json -Depth 8 -Compress }

# ---------- 会话建立 ----------
& bsk session stop --all 2>&1 | Out-Null
Start-Sleep -Seconds 1
$s = (& bsk session start --browser a26a92a8 --agent-name "外贸客户开发" --project "慧思观察" --json 2>&1 | Out-String) | ConvertFrom-Json
$sid = $s.session_id
Write-Host "SESSION=$sid"

& bsk navigate "https://g6.globalwits.cn/tradesearch/index" --session $sid --json 2>&1 | Out-Null
Start-Sleep -Seconds 7

# 取 context 的小工具
function Get-Ctx {
  $r = (& bsk sync --session $script:sid --json 2>&1 | Out-String) | ConvertFrom-Json
  return @{ ctx = $r.context_id; obs = $r.observation_id }
}
function Ev($js) {
  $c = Get-Ctx
  $raw = & bsk evaluate $js --session $script:sid --context $c.ctx --observation $c.obs --json 2>&1 | Out-String
  try { return (($raw | ConvertFrom-Json).value) } catch { return "EVAL_FAIL: $raw" }
}
$script:sid = $sid

# ---------- 1. 面板初始位置 ----------
$r = Ev '(function(){var p=document.querySelector(".conditionPanel");return p?String(Math.round(p.getBoundingClientRect().x)):"NO_PANEL";})()'
Write-Host "STEP1 初始 panelX = $r"

# ---------- 2. 点「设置条件」展开，循环复测 ----------
for ($i = 1; $i -le 6; $i++) {
  $c = Get-Ctx
  & bsk click --selector '.showConBtn' --session $script:sid --context $c.ctx --json 2>&1 | Out-Null
  Start-Sleep -Seconds 4
  $x = Ev '(function(){var p=document.querySelector(".conditionPanel");return p?String(Math.round(p.getBoundingClientRect().x)):"NO_PANEL";})()'
  Write-Host "STEP2 第$i次复测 panelX = $x"
  if ($x -eq '0') { break }
}

# ---------- 3. 字段行 label ----------
$rows = Ev @'
(function(){
  return JSON.stringify([...document.querySelectorAll('.conditionPanel .el-form-item')].map(function(f,i){
    var lab=f.querySelector('.el-form-item__label');
    var kind = f.querySelector('.el-range-editor')?'range' : (f.querySelector('.el-select')?'select':'-');
    var req = (f.className||'').indexOf('is-required')>=0;
    return {i:i, label: lab?lab.innerText.replace(/\s+/g,'').slice(0,20):'', kind:kind, required:req};
  }));
})()
'@
Write-Host "STEP3 字段行 = $rows"

# ---------- 4. 条件面板 footer 的所有按钮（含父容器）----------
$foot = Ev @'
(function(){
  var panel=document.querySelector('.conditionPanel');
  if(!panel) return 'NO_PANEL';
  var out=[];
  [...panel.querySelectorAll('button')].forEach(function(b){
    var r=b.getBoundingClientRect();
    if(r.width<=0) return;
    var p=b.parentElement;
    out.push({
      id: b.id||'',
      cls: (typeof b.className==='string'?b.className:''),
      txt: (b.innerText||'').trim(),
      y: Math.round(r.y),
      parentCls: p && typeof p.className==='string' ? p.className : '',
      grandCls: p && p.parentElement && typeof p.parentElement.className==='string' ? p.parentElement.className : ''
    });
  });
  return JSON.stringify(out);
})()
'@
Write-Host "STEP4 面板内全部可见按钮 = $foot"

# ---------- 5. 验证两个候选选择器是否指向同一个按钮 ----------
$sel = Ev @'
(function(){
  var byId = document.querySelector('#condition_panel_confirmbut');
  var byCls = document.querySelector('.conditionPanel-footer .el-button--success');
  var bySuccess = document.querySelector('.conditionPanel .el-button--success');
  var same = (byId && byCls && byId === byCls);
  return JSON.stringify({
    idHit: !!byId, idText: byId?byId.innerText.trim():'',
    footerClsHit: !!byCls, footerClsText: byCls?byCls.innerText.trim():'',
    successHit: !!bySuccess, successText: bySuccess?bySuccess.innerText.trim():'',
    sameElement: same,
    footerExistsInDom: !!document.querySelector('.conditionPanel-footer')
  });
})()
'@
Write-Host "STEP5 候选选择器比对 = $sel"

# ---------- 6. 打开数据源弹窗 ----------
$c = Get-Ctx
& bsk click --selector '.conditionPanel .canClickLabel' --session $script:sid --context $c.ctx --json 2>&1 | Out-Null
Start-Sleep -Seconds 4

$dlg = Ev @'
(function(){
  var cands=[...document.querySelectorAll('.el-dialog')].filter(function(d){
    var r=d.getBoundingClientRect();
    return r.width>100 && getComputedStyle(d).display!=='none';
  });
  if(!cands.length){
    // 退一步：找任意可见的弹窗容器
    var wraps=[...document.querySelectorAll('.el-dialog__wrapper')].filter(function(w){return getComputedStyle(w).display!=='none';});
    return JSON.stringify({found:false, visibleWrappers:wraps.length});
  }
  var d=cands[0], dr=d.getBoundingClientRect();
  var btns=[...d.querySelectorAll('button')].map(function(b){
    var r=b.getBoundingClientRect();
    var p=b.parentElement;
    return {id:b.id||'',cls:(typeof b.className==='string'?b.className:''),txt:(b.innerText||'').trim().slice(0,8),
            x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),
            parentCls:p&&typeof p.className==='string'?p.className:''};
  }).filter(function(b){return b.w>0;});
  var titleEl=d.querySelector('.el-dialog__title');
  return JSON.stringify({
    found:true,
    rect:{x:Math.round(dr.x),y:Math.round(dr.y),w:Math.round(dr.width),h:Math.round(dr.height)},
    title: titleEl?titleEl.innerText.trim():'',
    tabs: [...d.querySelectorAll('.el-tabs__item')].map(function(t){return (t.innerText||'').trim();}),
    countryCount: d.querySelectorAll('label.el-checkbox.country').length,
    buttons: btns
  });
})()
'@
Write-Host "STEP6 数据源弹窗 = $dlg"

# ---------- 7. 收尾：不关会话，留给下一步；但打印 sid ----------
Write-Host "DONE sid=$sid"
Set-Content "$env:TEMP\bsk_sid.txt" -Value $sid -NoNewline
